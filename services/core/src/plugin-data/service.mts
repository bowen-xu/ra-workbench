import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {DataResult} from '@research-assistant/workbench-backend-sdk/data';
import {executeOnConnection, PluginDataError as StatementError} from '../data-interface/plugin-resources.mts';
import type {DatabaseGuard} from '../data-interface/database.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import type {PluginDataPolicy} from '../storage/plugin-data-policy.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {PluginBackend} from './backend.mts';
import type {JsonValue as BackendJson} from '@research-assistant/workbench-backend-sdk/plugin-backend';
import {loadPluginData, type PluginData} from './declaration.mts';
import {notifyDeleteListeners} from './delete-notifications.mts';
import type {PluginSchemaStatus} from './migrations.mts';
import {PluginDataError} from './errors.mts';
import {createDefaultParticipantRegistry, ParticipantError, type PluginParticipantRegistry} from './participants/index.mts';

/** Limits of one plugin transaction. Other writes wait while it runs. */
export const OPERATION_DEADLINE_MS = 30_000, STATEMENT_LIMIT = 10_000, RECEIPT_LIMIT = 256;

export interface PluginOperationRequest {
  readonly packageKey: string;
  readonly capability: string;
  readonly operation: string;
  readonly payload: JsonValue;
  /** Required for a write; a retry with the same id returns the first result. */
  readonly requestId?: string;
  readonly signal?: AbortSignal;
}

/** One package's backend, used by one operation at a time. */
class BackendSlot {
  backend: PluginBackend | undefined;
  private tail: Promise<void> = Promise.resolve();
  run<Value>(action: (slot: BackendSlot) => Promise<Value>): Promise<Value> {
    const next = this.tail.then(() => action(this));
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }
}

/** Runs the operations plugins declare. Core opens the transaction, installs
 * the plugin's authorization and executes the statements its backend asks
 * for; the plugin process never holds the connection. */
export class PluginDataService implements AsyncDisposable {
  private store: AppStore | undefined;
  private readonly declarations = new Map<string, Promise<PluginData | undefined>>();
  private readonly backends = new Map<string, BackendSlot>();
  private readonly participants: PluginParticipantRegistry;
  private stopped = false;
  constructor(private readonly catalog: RuntimePluginCatalog,
    private readonly options: {
      readonly deadlineMs?: number;
      readonly participants?: PluginParticipantRegistry;
      readonly revealFiles?: (directory: string, paths: readonly string[]) => Promise<void>;
    } = {}) {
    this.participants = options.participants ?? createDefaultParticipantRegistry();
  }

  /** The store opened with these packages' schemas. */
  attach(store: AppStore): void {this.store = store;}

  /** Undefined when the package declares no data. Failures are not cached. */
  declaration(packageKey: string): Promise<PluginData | undefined> {
    let loading = this.declarations.get(packageKey);
    if (loading === undefined) {
      loading = this.catalog.package(packageKey).then(package_ => loadPluginData(this.catalog, package_));
      this.declarations.set(packageKey, loading);
      loading.catch(() => this.declarations.delete(packageKey));
    }
    return loading;
  }

  /** Whether the package serves `operation` under `capability`. */
  async serves(packageKey: string, capability: string, operation: string): Promise<boolean> {
    const declared = (await this.declaration(packageKey))?.operations.get(operation);
    return declared !== undefined && declared.capability === capability;
  }

  async run(request: PluginOperationRequest): Promise<JsonValue> {
    if (this.stopped) throw new PluginDataError('plugin_data_stopping', '应用正在关闭，插件操作未执行。', 'notStarted');
    const store = this.store;
    if (store === undefined) throw new PluginDataError('plugin_data_unavailable', '数据库尚未就绪。', 'notStarted');
    const data = await this.declaration(request.packageKey);
    const operation = data?.operations.get(request.operation);
    if (data === undefined || operation === undefined || operation.capability !== request.capability)
      throw new PluginDataError('plugin_operation_unavailable', '插件包没有声明此操作。', 'notStarted',
        {packageKey: request.packageKey, capability: request.capability, operation: request.operation});
    const schema = store.pluginSchema(data.pluginId);
    if (schema === undefined) throw new PluginDataError('plugin_data_not_migrated', '插件数据未在本次启动时准备，请重启应用。', 'notStarted', {pluginId: data.pluginId});
    if (schema.kind === 'refused') throw schema.error;
    if (operation.access === 'write' && (typeof request.requestId !== 'string' || request.requestId.length === 0 || request.requestId.length > 128))
      throw new PluginDataError('plugin_operation_request_id_required', '写入操作需要请求标识。', 'notStarted', {operation: request.operation});
    return this.slot(request.packageKey).run(async slot => {
      let backend = slot.backend;
      if (backend === undefined || !backend.usable) {
        slot.backend = undefined;
        await backend?.[Symbol.asyncDispose]().catch(() => undefined);
        backend = slot.backend = await PluginBackend.start(this.catalog, data);
      }
      const guard = await store.connection();
      try {
        const invokePluginRead = (capability: string, opName: string, nestedPayload: JsonValue): Promise<JsonValue> =>
          this.invokeNestedRead(data.pluginId, guard.raw, store, capability, opName, nestedPayload, request.signal, 1);
        return await transact(guard, store, this.participants, backend, data, schema, operation.access, request, this.options.deadlineMs ?? OPERATION_DEADLINE_MS, this.options.revealFiles, invokePluginRead);
      }
      finally {await guard.close();}
    });
  }

  private async invokeNestedRead(
    callerPluginId: string,
    db: Connection,
    store: AppStore,
    capability: string,
    operationName: string,
    payload: JsonValue,
    signal: AbortSignal | undefined,
    depth: number,
  ): Promise<JsonValue> {
    if (depth > 2) throw new ParticipantError('plugin_call_depth_exceeded', '跨插件调用深度超过上限。');
    const listing = await this.catalog.discover();
    let target: PluginData | undefined;
    for (const pkg of listing.packages) {
      const candidate = await this.declaration(pkg.packageKey);
      if (candidate === undefined || candidate.pluginId === callerPluginId) continue;
      const op = candidate.operations.get(operationName);
      if (op !== undefined && op.capability === capability && op.access === 'read') {
        target = candidate;
        break;
      }
    }
    if (target === undefined) {
      throw new ParticipantError('capability_unavailable', `未找到提供只读能力 ${capability}/${operationName} 的已启用插件。`);
    }
    const targetSchema = store.pluginSchema(target.pluginId);
    if (targetSchema === undefined || targetSchema.kind !== 'ready') {
      throw new ParticipantError('capability_unavailable', `目标插件 ${target.pluginId} 数据未就绪。`);
    }
    const targetData = target;
    return this.slot(targetData.packageKey).run(async slot => {
      let backend = slot.backend;
      if (backend === undefined || !backend.usable) {
        slot.backend = undefined;
        await backend?.[Symbol.asyncDispose]().catch(() => undefined);
        backend = slot.backend = await PluginBackend.start(this.catalog, targetData);
      }
      const nestedPolicy: PluginDataPolicy = {
        prefix: targetData.prefix, mode: 'operation', access: 'read',
        objects: targetSchema.objects, hostTriggers: targetSchema.hostTriggers,
        reads: targetData.reads, references: targetSchema.references,
      };
      await db.pluginPolicy!(nestedPolicy);
      const deadline = Date.now() + (this.options.deadlineMs ?? OPERATION_DEADLINE_MS);
      const id = `nested-${depth}`;
      try {
        await backend.send({type: 'operation', id, operation: operationName, access: 'read', payload: plainJson(payload)}, signal);
        for (let executed = 0; ; ) {
          const message = await backend.receive(deadline, signal);
          if (message.type === 'fail' && message.id === id) {
            throw new ParticipantError(message.error.code, message.error.message, message.error.details);
          }
          if (message.type === 'complete' && message.id === id) return message.result;
          if (message.type === 'participant' && message.id === id && message.sequence === executed) {
            if (++executed > STATEMENT_LIMIT) throw new ParticipantError('plugin_backend_statement_limit', '跨插件操作语句超限。');
            if (!targetData.participants.includes(message.participant)) {
              await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_participant_denied', message: `插件未声明 Core 参与者：${message.participant}。`}}, signal);
              continue;
            }
            await db.pluginPolicy!(null);
            let out: JsonValue;
            try {
              out = await this.participants.invoke({
                pluginId: targetData.pluginId, packageKey: targetData.packageKey, operationAccess: 'read', db, store,
                ...(signal === undefined ? {} : {signal}),
                ...(this.options.revealFiles === undefined ? {} : {revealFiles: this.options.revealFiles}),
                invokePluginRead: (cap, op, p) => this.invokeNestedRead(targetData.pluginId, db, store, cap, op, p, signal, depth + 1),
              }, message.participant, message.action, message.payload);
            } catch (cause) {
              await db.pluginPolicy!(nestedPolicy);
              if (cause instanceof ParticipantError) {
                await backend.send({type: 'error', id, sequence: message.sequence, error: {code: cause.code, message: cause.message}}, signal);
                continue;
              }
              throw cause;
            }
            await db.pluginPolicy!(nestedPolicy);
            await backend.send({type: 'participantResult', id, sequence: message.sequence, result: plainJson(out)}, signal);
            continue;
          }
          if (message.type !== 'execute' || message.id !== id || message.sequence !== executed) {
            backend.end();
            throw new ParticipantError('plugin_backend_protocol_invalid', '目标插件后台响应协议无效。');
          }
          if (++executed > STATEMENT_LIMIT) throw new ParticipantError('plugin_backend_statement_limit', '跨插件操作语句超限。');
          const stmt = targetData.statements.get(message.statement);
          if (stmt === undefined || stmt.grant().access === 'write') {
            await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_data_statement_unavailable', message: '目标语句不可用于只读调用。'}}, signal);
            continue;
          }
          const res = await executeOnConnection(db, stmt, {id: stmt.grant().id, version: stmt.grant().version, arguments: message.arguments}, 'read', true);
          await backend.send({type: 'result', id, sequence: message.sequence, result: res}, signal);
        }
      } finally {
        await db.pluginPolicy!(null);
      }
    });
  }

  private slot(packageKey: string): BackendSlot {
    let slot = this.backends.get(packageKey);
    if (slot === undefined) {slot = new BackendSlot(); this.backends.set(packageKey, slot);}
    return slot;
  }

  /** Waits for running operations, then ends every backend. */
  async shutdown(): Promise<void> {
    this.stopped = true;
    const failures: unknown[] = [];
    for (const slot of this.backends.values()) {
      try {await slot.run(async current => {const backend = current.backend; current.backend = undefined; await backend?.shutdown();});} catch (cause) {failures.push(cause);}
    }
    if (failures.length > 0) throw new AggregateError(failures, 'plugin_data_shutdown_failed');
  }
  [Symbol.asyncDispose](): Promise<void> {return this.shutdown();}
}

/** The backend protocol carries plain JSON numbers. */
function plainJson(value: JsonValue): BackendJson {
  if (typeof value === 'bigint') {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))
      throw new PluginDataError('plugin_backend_value_unsafe', '插件请求中的整数超出安全范围。', 'notStarted');
    return Number(value);
  }
  if (Array.isArray(value)) return value.map(plainJson);
  if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plainJson(item)]));
  return value as BackendJson;
}
function payloadDigest(operation: string, payload: JsonValue): string {
  return createHash('sha256').update(encodeCanonicalJsonValue({operation, payload})).digest('hex');
}
function storageFailure(code: string, phase: string, cause: unknown, outcome: 'notStarted' | 'rolledBack' | 'unknown'): PluginDataError {
  return new PluginDataError(code, outcome === 'unknown' ? '插件数据的提交结果未确认，请重新载入后核对。' : '插件数据操作失败。', outcome,
    {phase, databaseError: SafeDatabaseError.sql(phase, cause).toJSON()}, {cause});
}

async function transact(guard: DatabaseGuard, store: AppStore, participants: PluginParticipantRegistry, backend: PluginBackend, data: PluginData, schema: Extract<PluginSchemaStatus, {kind: 'ready'}>, access: 'read' | 'write', request: PluginOperationRequest, deadlineMs: number, revealFiles?: (directory: string, paths: readonly string[]) => Promise<void>, invokePluginRead?: (capability: string, operation: string, payload: JsonValue) => Promise<JsonValue>): Promise<JsonValue> {
  const db = guard.raw;
  if (db.pluginPolicy === undefined) throw new PluginDataError('plugin_data_policy_unavailable', '当前数据库连接不能限制插件语句。', 'notStarted');
  const digest = payloadDigest(request.operation, request.payload);
  try {await db.exec(access === 'write' ? 'begin immediate' : 'begin deferred');}
  catch (cause) {throw storageFailure('plugin_data_storage_error', 'begin', cause, 'notStarted');}
  let policy = false;
  const rollback = async (): Promise<void> => {
    if (policy) {await db.pluginPolicy!(null); policy = false;}
    if (db.inTransaction) await db.exec('rollback');
  };
  try {
    if (access === 'write') {
      const receipt = await db.get('select operation, payload_sha256, result_json from plugin_operation_receipts where plugin_id = ?1 and request_id = ?2', data.pluginId, request.requestId);
      if (receipt !== undefined) {
        await rollback();
        if (receipt.operation !== request.operation || receipt.payload_sha256 !== digest)
          throw new PluginDataError('plugin_operation_request_reused', '同一请求标识已用于其他内容。', 'notStarted', {requestId: request.requestId!});
        return decodeJsonValue(new TextEncoder().encode(String(receipt.result_json)));
      }
    }
    const activePolicy: PluginDataPolicy = {prefix: data.prefix, mode: 'operation', access, objects: schema.objects, hostTriggers: schema.hostTriggers, reads: data.reads, references: schema.references};
    await db.pluginPolicy(activePolicy); policy = true;
    const maxDeadline = Date.now() + deadlineMs + 125_000;
    let deadline = Date.now() + deadlineMs;
    const id = request.requestId ?? 'read';
    await backend.send({type: 'operation', id, operation: request.operation, access, payload: plainJson(request.payload)}, request.signal);
    for (let executed = 0; ; ) {
      const message = await backend.receive(deadline, request.signal);
      if (message.type === 'fail' && message.id === id) {
        await rollback();
        // The plugin's own diagnostic fields stay at the top level of its error.
        const details = message.error.details;
        throw new PluginDataError(message.error.code, message.error.message, 'rolledBack',
          details !== undefined && isJsonObject(details) ? Object.fromEntries(Object.entries(details).filter(([key]) => !['code', 'message', 'outcome'].includes(key)))
            : details === undefined ? {} : {details});
      }
      if (message.type === 'complete' && message.id === id) {
        await db.pluginPolicy(null); policy = false;
        if (access === 'write') await recordReceipt(db, data.pluginId, request, digest, message.result);
        try {await db.exec('commit');}
        catch (cause) {
          if (db.inTransaction) {await db.exec('rollback'); throw storageFailure('plugin_data_storage_error', 'commit', cause, 'rolledBack');}
          guard.requireRecovery(); throw storageFailure('plugin_data_storage_error', 'commit', cause, 'unknown');
        }
        return message.result;
      }
      if (message.type === 'notifyDelete') {
        if (message.id !== id || message.sequence !== executed) {
          backend.end(); throw backend.failure('plugin_backend_protocol_invalid', '插件后台进程的请求不符合协议。');
        }
        if (++executed > STATEMENT_LIMIT) {backend.end(); throw backend.failure('plugin_backend_statement_limit', '插件操作执行的语句超过上限。');}
        if (access !== 'write') {
          await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_data_statement_unavailable',
            message: '只读操作不能发送删除通知。'}}, request.signal);
          continue;
        }
        let affected: bigint;
        try {affected = await notifyDeleteListeners(db, message.entity, message.recordId, activePolicy);}
        catch (cause) {backend.end(); throw cause;}
        await backend.send({type: 'result', id, sequence: message.sequence, result: {kind: 'affected', value: affected}}, request.signal);
        continue;
      }
      if (message.type === 'participant') {
        if (message.id !== id || message.sequence !== executed) {
          backend.end(); throw backend.failure('plugin_backend_protocol_invalid', '插件后台进程的请求不符合协议。');
        }
        if (++executed > STATEMENT_LIMIT) {backend.end(); throw backend.failure('plugin_backend_statement_limit', '插件操作执行的语句超过上限。');}
        if (!data.participants.includes(message.participant)) {
          await backend.send({type: 'error', id, sequence: message.sequence, error: {
            code: 'plugin_participant_denied', message: `插件未声明 Core 参与者：${message.participant}。`,
          }}, request.signal);
          continue;
        }
        let participantOutput: JsonValue;
        // Core participants run outside the plugin SQLite authorizer (ADR 0017 §4.2)
        // in the same active transaction; restore the plugin policy before returning.
        await db.pluginPolicy(null); policy = false;
        const participantStart = Date.now();
        try {
          participantOutput = await participants.invoke({
            pluginId: data.pluginId, packageKey: data.packageKey, operationAccess: access, db, store,
            ...(request.signal === undefined ? {} : {signal: request.signal}),
            ...(revealFiles === undefined ? {} : {revealFiles}),
            ...(invokePluginRead === undefined ? {} : {invokePluginRead}),
          }, message.participant, message.action, message.payload);
        } catch (cause) {
          if (cause instanceof ParticipantError) {
            if (message.participant === 'core.process') deadline = Math.min(maxDeadline, deadline + (Date.now() - participantStart));
            await db.pluginPolicy(activePolicy); policy = true;
            await backend.send({type: 'error', id, sequence: message.sequence, error: {
              code: cause.code, message: cause.message,
              ...(cause.details === undefined ? {} : {details: plainJson(cause.details)}),
            }}, request.signal);
            continue;
          }
          backend.end();
          throw cause;
        }
        if (message.participant === 'core.process') deadline = Math.min(maxDeadline, deadline + (Date.now() - participantStart));
        await db.pluginPolicy(activePolicy); policy = true;
        await backend.send({type: 'participantResult', id, sequence: message.sequence, result: plainJson(participantOutput)}, request.signal);
        continue;
      }
      if (message.type !== 'execute' || message.id !== id || message.sequence !== executed) {
        backend.end(); throw backend.failure('plugin_backend_protocol_invalid', '插件后台进程的请求不符合协议。');
      }
      if (++executed > STATEMENT_LIMIT) {backend.end(); throw backend.failure('plugin_backend_statement_limit', '插件操作执行的语句超过上限。');}
      const statement = data.statements.get(message.statement);
      let result: DataResult;
      if (statement === undefined || (access === 'read' && statement.grant().access === 'write')) {
        await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_data_statement_unavailable',
          message: '语句未声明，或只读操作请求了写入语句。'}}, request.signal);
        continue;
      }
      const useHostCtes = statement.grant().access === 'write'
        && (schema.hostCtes?.length ?? 0) > 0
        && !/\bwith\b/iu.test(statement.sql());
      if (useHostCtes) {
        await db.pluginPolicy({...activePolicy, hostTriggers: [...schema.hostTriggers, ...schema.hostCtes!]});
      }
      try {
        result = await executeOnConnection(db, statement, {id: statement.grant().id, version: statement.grant().version, arguments: message.arguments},
          statement.grant().access, true);
      } catch (cause) {
        if (!(cause instanceof StatementError)) throw cause;
        // SQLITE_AUTH: the plugin's authorization refused the statement.
        const denied = cause.sqliteExtendedCode !== undefined && (cause.sqliteExtendedCode & 0xff) === 23;
        await backend.send({type: 'error', id, sequence: message.sequence, error: {code: denied ? 'plugin_data_denied' : cause.code,
          message: denied ? '插件只能访问自己的数据。' : cause.message, details: plainJson(cause.toJSON() as JsonValue)}}, request.signal);
        continue;
      } finally {
        if (useHostCtes) await db.pluginPolicy(activePolicy);
      }
      await backend.send({type: 'result', id, sequence: message.sequence, result}, request.signal);
    }
  } catch (cause) {
    try {await rollback();}
    catch (rollbackCause) {guard.requireRecovery(); throw storageFailure('plugin_data_storage_error', 'rollback', rollbackCause, 'unknown');}
    if (cause instanceof PluginDataError) {
      if (cause.outcome === 'notStarted' && access === 'write') return Promise.reject(new PluginDataError(cause.code, cause.message, 'rolledBack', cause.details, {cause}));
      throw cause;
    }
    throw storageFailure('plugin_data_storage_error', 'execute', cause, 'rolledBack');
  }
}

async function recordReceipt(db: Connection, pluginId: string, request: PluginOperationRequest, digest: string, result: JsonValue): Promise<void> {
  await db.run("insert into plugin_operation_receipts (plugin_id, request_id, operation, payload_sha256, result_json, created_at) values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
    pluginId, request.requestId, request.operation, digest, new TextDecoder().decode(encodeJsonValue(result)));
  await db.run(`delete from plugin_operation_receipts where plugin_id = ?1 and request_id not in
    (select request_id from plugin_operation_receipts where plugin_id = ?1 order by created_at desc, request_id desc limit ${RECEIPT_LIMIT})`, pluginId);
}
