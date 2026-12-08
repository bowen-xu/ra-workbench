/** Internal executor only. Product admission still refuses fileResults and
 * the file-result capability is deliberately not published. */
import {randomUUID} from 'node:crypto';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PluginFileResultDeclaration} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {prepareStatement, sqlValue, sqlFailure, PluginDataError as StatementError} from '../../data-interface/plugin-resources.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {Statement} from '../../storage/connection.mts';
import type {AcceptedDataResource} from '../../runtime-plugins/data.mts';
import type {PluginBackend} from '../backend.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import type {RuntimePluginCatalog} from '../../runtime-plugins/index.mts';
import {SafeDatabaseError} from '../../runtime-plugins/native/safe-database-error.mts';
import type {PluginDataPolicy} from '../../storage/plugin-data-policy.mts';
import type {PluginData} from '../declaration.mts';
import type {PluginSchemaStatus} from '../migrations.mts';
import type {PluginOperationRequest} from '../service.mts';
import type {BackendSlot} from '../nested-read.mts';
import {PluginDataError, PluginDeclaredError, type PluginDataOutcome} from '../errors.mts';
import {RequestFileLease, FILE_CHUNK_BYTES, type FileResultBudget} from './lease.mts';

export interface FileResultLimits extends FileResultBudget {readonly deadlineMs: number}
type ReadySchema = Extract<PluginSchemaStatus, {kind: 'ready'}>;
function storage(phase: string, cause: unknown, outcome: PluginDataOutcome = 'rolledBack'): PluginDataError {
  return new PluginDataError('plugin_data_storage_error', '插件只读文件结果的数据操作未完成。', outcome,
    {phase, databaseError: SafeDatabaseError.sql(phase, cause).toJSON()}, {cause});
}

/** The caller holds this package slot. This entry borrows its Core guard only
 * after lease preflight, and releases it before file cleanup. No nested
 * calls, arbitrary statements, participants, paths or file descriptors cross
 * the backend protocol. The original shared backend stays alive on success. */
export async function exchangeFileResult(catalog: RuntimePluginCatalog, slot: BackendSlot, store: AppStore,
  data: PluginData, schema: ReadySchema, declaration: PluginFileResultDeclaration, request: PluginOperationRequest,
  limits: FileResultLimits): Promise<JsonValue> {
  const backend = slot.backend, operation = data.operations.get(request.operation), resource = data.statements.get(declaration.statement);
  if (backend === undefined || !backend.usable || backend.data !== data || data.backendProtocol !== 2
    || declaration.operation !== request.operation || declaration.capability !== request.capability
    || request.packageKey !== data.packageKey || request.valueFormat !== 'exact-json'
    || operation?.access !== 'read' || operation.capability !== declaration.capability || operation.encoding !== 'exact-json'
    || resource === undefined || resource.packageKey() !== data.packageKey || resource.ownerId() !== data.pluginId
    || resource.grant().access !== 'read' || resource.grant().columns.length !== 1 || resource.grant().columns[0]?.dataType !== 'text')
    throw new PluginDataError('plugin_file_operation_unavailable', '插件未提供本次绑定的只读文件结果。', 'notStarted');
  if (!Number.isSafeInteger(limits.deadlineMs) || limits.deadlineMs <= 0 || limits.deadlineMs > 2_147_483_647) throw new PluginDataError('plugin_file_budget_invalid', '文件结果预算无效。', 'notStarted');
  if (request.signal?.aborted) throw new PluginDataError('plugin_backend_cancelled', '插件只读操作已取消。', 'notStarted');
  if (slot.fileLease !== undefined) throw new PluginDataError('plugin_file_cleanup_unconfirmed', '旧请求文件尚未确认清理，本次未取得数据库连接。', 'notStarted');
  const id = randomUUID(), deadline = Date.now() + limits.deadlineMs, timeout = AbortSignal.timeout(limits.deadlineMs);
  const signal = request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]);
  const check = (): void => {
    if (request.signal?.aborted) throw new PluginDataError('plugin_backend_cancelled', '插件只读操作已取消。', 'notStarted');
    if (timeout.aborted || Date.now() > deadline) throw new PluginDataError('plugin_backend_timeout', '插件文件结果未在期限内完成。', 'notStarted');
  };
  const lease = await RequestFileLease.create(catalog, limits, owner => {
    slot.fileLease = owner; return () => {if (slot.fileLease === owner) slot.fileLease = undefined;};
  }, check);
  let guard: DatabaseGuard | undefined, value: JsonValue = null, failure: unknown, outcome: PluginDataOutcome = 'notStarted';
  try {
    check(); guard = await store.connection(); check();
    value = await transactFileResult(guard, backend, resource); outcome = 'committed';
  } catch (cause) {failure = cause; if (cause instanceof PluginDataError) outcome = cause.outcome;}
  finally {
    if (guard !== undefined) try {await guard.close();} catch (cause) {
      // close has already released its admission callback. Calling block on
      // that expired guard would replace the original failure with misuse.
      const causeWithPrimary = failure === undefined ? cause : new AggregateError([failure, cause], 'file guard release unconfirmed', {cause: failure});
      failure = failure instanceof PluginDataError ? new PluginDataError(failure.code, failure.message, 'unknown',
        {...failure.details, executionOutcome: failure.outcome, releaseError: SafeDatabaseError.sql('release', cause).toJSON()}, {cause: causeWithPrimary})
        : new PluginDataError('plugin_data_storage_error', '插件只读文件结果的数据连接释放未确认。', 'unknown',
          {phase: 'release', executionOutcome: outcome, databaseError: SafeDatabaseError.sql('release', cause).toJSON()}, {cause: causeWithPrimary});
      outcome = 'unknown';
    }
  }
  try {await lease.close(); if (slot.fileLease === lease) slot.fileLease = undefined;}
  catch (cleanup) {
    const details = {cleanupUnconfirmed: true, cleanupCode: 'plugin_file_cleanup_unconfirmed'};
    const cause = failure === undefined ? cleanup : new AggregateError([failure, cleanup], 'plugin file cleanup unconfirmed', {cause: failure});
    if (failure instanceof PluginDeclaredError) throw new PluginDeclaredError(failure.code, failure.message, {...failure.details, ...details}, {cause});
    if (failure instanceof PluginDataError) throw new PluginDataError(failure.code, failure.message, failure.outcome, {...failure.details, ...details}, {cause});
    throw new PluginDataError('plugin_file_cleanup_unconfirmed', '插件请求文件未确认清理，所有权已保留。', outcome,
      {packageKey: data.packageKey, operation: request.operation, operationRequestId: id, ...details}, {cause});
  }
  if (failure !== undefined) throw failure;
  return value;

  async function transactFileResult(guard: DatabaseGuard, backend: PluginBackend, resource: AcceptedDataResource): Promise<JsonValue> {
  const db = guard.raw;
  if (db.pluginPolicy === undefined) throw new PluginDataError('plugin_data_policy_unavailable', '数据库不能限制插件语句。', 'notStarted');
  let transaction = false, policy = false, began = false, sendAttempted = false, terminal = false;
  let state: 'initial' | 'reading' | 'eof' | 'writing' = 'initial', sequence = 0, acknowledgedOutput = false;
  const requireTransaction = (): void => {
    if (transaction && !db.inTransaction) {
      transaction = false; guard.requireRecovery(); if (sendAttempted && !terminal) backend.end();
      throw storage('transaction', new Error('transaction ended'), 'unknown');
    }
  };
  const rollback = async (): Promise<void> => {
    if (policy) {await db.pluginPolicy!(null); policy = false;}
    if (transaction) {requireTransaction(); await db.exec('rollback'); transaction = false;}
  };
  const protocol: () => never = () => {backend.end(); throw backend.failure('plugin_backend_protocol_invalid', '插件文件结果的阶段或请求身份不符。');};
  try {
    try {await db.exec('begin deferred'); transaction = true; began = true;} catch (cause) {throw storage('begin', cause, 'notStarted');}
    const granted: PluginDataPolicy = {prefix: data.prefix, mode: 'operation', access: 'read', objects: schema.objects,
      hostTriggers: [...schema.hostTriggers, ...(schema.hostCtes ?? [])], reads: data.reads, references: schema.references};
    await db.pluginPolicy(granted); policy = true;
    check(); sendAttempted = true;
    await backend.send({type: 'fileOperation', id, operation: request.operation, payload: request.payload}, signal);
    for (;;) {
      check(); const frame = await backend.receive(deadline, signal); requireTransaction(); check();
      if (frame.type === 'ready' || frame.id !== id) protocol();
      if (frame.type === 'fail') {
        terminal = true;
        const details = frame.error.details;
        throw new PluginDeclaredError(frame.error.code, frame.error.message, details === undefined ? {}
          : isJsonObject(details) ? Object.fromEntries(Object.entries(details).filter(([key]) => !['code','message','outcome'].includes(key))) : {details});
      }
      if (frame.type === 'complete') {
        if ((state !== 'eof' && state !== 'writing') || !acknowledgedOutput || frame.result !== null) protocol();
        terminal = true;
        const result = await lease.seal(); check();
        await db.pluginPolicy(null); policy = false; requireTransaction();
        try {await db.exec('commit'); transaction = false;}
        catch (cause) {
          if (!db.inTransaction) {transaction = false; guard.requireRecovery(); throw storage('commit', cause, 'unknown');}
          throw storage('commit', cause);
        }
        try {check();} catch (cause) {
          if (cause instanceof PluginDataError) throw new PluginDataError(cause.code, cause.message, 'committed', cause.details, {cause});
          throw cause;
        }
        return result;
      }
      if (frame.type !== 'fileOpen' && frame.type !== 'fileRead' && frame.type !== 'fileWrite') protocol();
      if (frame.sequence !== sequence || sequence === Number.MAX_SAFE_INTEGER) protocol(); sequence++;
      if (frame.type === 'fileOpen') {
        if (state !== 'initial' || frame.statement !== declaration.statement) protocol(); state = 'reading';
        let statement: Statement | undefined, openFailure: unknown;
        try {
          const call = {id: resource.grant().id, version: resource.grant().version, arguments: frame.arguments};
          statement = await prepareStatement(db, resource, call, 'read', true);
          try {await statement.bind(frame.arguments.map(sqlValue));} catch (cause) {throw sqlFailure(resource, 'query', cause);}
          try {await lease.openInput(statement, signal);} catch (cause) {throw cause instanceof PluginDataError ? cause : sqlFailure(resource, 'read', cause);}
        } catch (cause) {openFailure = cause;}
        try {await statement?.finalize();}
        catch (finalize) {
          const cause = openFailure === undefined ? finalize : new AggregateError([openFailure, finalize], 'file statement finalize failed', {cause: openFailure});
          if (openFailure instanceof StatementError) throw new PluginDataError(openFailure.code, openFailure.message, 'rolledBack',
            {statementError: openFailure.toJSON(), finalizeError: SafeDatabaseError.sql('finalize', finalize).toJSON()}, {cause});
          throw storage('finalize', cause);
        }
        if (openFailure !== undefined) {
          requireTransaction();
          if (!(openFailure instanceof StatementError)) throw openFailure;
          await backend.send({type: 'error', id, sequence: frame.sequence, error: {
            code: openFailure.code, message: openFailure.message, details: openFailure.toJSON(),
          }}, signal); continue;
        }
        requireTransaction(); await backend.send({type: 'fileReady', id, sequence: frame.sequence}, signal);
      } else if (frame.type === 'fileRead') {
        if (state !== 'reading') protocol();
        const input = await lease.readInput(); if (input.eof) state = 'eof';
        await backend.send({type: 'fileInput', id, sequence: frame.sequence, bytesBase64: input.bytes.toString('base64'), eof: input.eof}, signal);
      } else {
        if (state !== 'eof' && state !== 'writing') protocol();
        const bytes = Buffer.from(frame.bytesBase64, 'base64');
        if (bytes.length === 0 || bytes.length > FILE_CHUNK_BYTES || bytes.toString('base64') !== frame.bytesBase64) protocol();
        state = 'writing'; await lease.appendOutput(bytes);
        await backend.send({type: 'fileAck', id, sequence: frame.sequence}, signal); acknowledgedOutput = true;
      }
    }
  } catch (cause) {
    const interruptedOutcome = cause instanceof PluginDataError && (cause.outcome === 'unknown' || cause.outcome === 'committed') ? cause.outcome : began ? 'rolledBack' : 'notStarted';
    const interrupted = request.signal?.aborted ? new PluginDataError('plugin_backend_cancelled', '插件只读操作已取消。', interruptedOutcome, {}, {cause})
      : timeout.aborted || Date.now() > deadline ? new PluginDataError('plugin_backend_timeout', '插件文件结果未在期限内完成。', interruptedOutcome, {}, {cause}) : cause;
    // Quarantine an unfinished request even when rollback itself fails. The
    // original slot still retains its backend until process close is known.
    if (sendAttempted && !terminal && !(cause instanceof PluginDeclaredError)) backend.end();
    try {await rollback();}
    catch (cleanup) {guard.requireRecovery(); throw storage('rollback', new AggregateError([interrupted, cleanup], 'file rollback unconfirmed', {cause: interrupted}), 'unknown');}
    if (interrupted instanceof PluginDataError) {
      if (began && interrupted.outcome === 'notStarted') throw new PluginDataError(interrupted.code, interrupted.message, 'rolledBack', interrupted.details, {cause: interrupted});
      throw interrupted;
    }
    throw storage('execute', interrupted);
  }
  }
}
