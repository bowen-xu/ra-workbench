import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue as BackendJson} from '@research-assistant/workbench-backend-sdk/plugin-backend';
import {executeOnConnection, PluginDataError as StatementError} from '../data-interface/plugin-resources.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import type {PluginDataPolicy} from '../storage/plugin-data-policy.mts';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {PluginBackend} from './backend.mts';
import type {PluginData} from './declaration.mts';
import {OPERATION_DEADLINE_MS, STATEMENT_LIMIT} from './limits.mts';
import type {PluginSchemaStatus} from './migrations.mts';
import {ParticipantError, type ParticipantContext, type PluginParticipantRegistry} from './participants/index.mts';
import type {RequestFileLease} from './file-results/lease.mts';

type ReadySchema = Extract<PluginSchemaStatus, {kind: 'ready'}>;

/** One package's backend, used by one operation at a time. */
export class BackendSlot {
  backend: PluginBackend | undefined;
  /** Core-only file I/O remains owned here after an unconfirmed cleanup. */
  fileLease: RequestFileLease | undefined;
  private tail: Promise<void> = Promise.resolve();
  run<Value>(action: (slot: BackendSlot) => Promise<Value>, waiting?: {readonly signal: AbortSignal; readonly cancelled: () => Error}): Promise<Value> {
    if (waiting === undefined) {
      const next = this.tail.then(() => action(this));
      this.tail = next.then(() => undefined, () => undefined);
      return next;
    }
    const {signal, cancelled: failure} = waiting;
    if (signal.aborted) return Promise.reject(failure());
    let started = false, cancelled = false;
    let rejectWaiting!: (cause: Error) => void;
    const interrupted = new Promise<never>((_resolve, reject) => {rejectWaiting = reject;});
    const onAbort = (): void => {if (!started) {cancelled = true; rejectWaiting(failure());}};
    signal.addEventListener('abort', onAbort, {once: true});
    const next = this.tail.then(() => {
      if (cancelled) throw failure();
      started = true;
      signal.removeEventListener('abort', onAbort);
      return action(this);
    });
    // Retain the cancelled position until prior work ends, but never run it.
    this.tail = next.then(() => undefined, () => undefined);
    return Promise.race([next, interrupted]).finally(() => signal.removeEventListener('abort', onAbort));
  }
}

/** The service parts a nested read needs; the plugin data service supplies them. */
export interface NestedReadHost {
  readonly catalog: RuntimePluginCatalog;
  readonly participants: PluginParticipantRegistry;
  readonly deadlineMs: number;
  readonly revealFiles?: (directory: string, paths: readonly string[]) => Promise<void>;
  declaration(packageKey: string): Promise<PluginData | undefined>;
  slot(packageKey: string): BackendSlot;
}

/** The enabled plugin outside `chain` that declares this read operation.
 * `chain` lists the plugins whose backend slots this call already holds,
 * outermost first; one of them can never answer while the call waits. */
export async function findReadProvider(
  host: NestedReadHost,
  chain: readonly string[],
  capability: string,
  operationName: string,
  valueFormat?: 'exact-json',
): Promise<PluginData | undefined> {
  const listing = await host.catalog.discover();
  for (const pkg of listing.packages) {
    const candidate = await host.declaration(pkg.packageKey);
    if (candidate === undefined || chain.includes(candidate.pluginId)) continue;
    if (candidate.backgroundWork?.some(item => [item.start,item.advance,item.inspect].includes(operationName))) continue;
    if (candidate.modelTransforms?.some(item => [item.prepare,item.parse].includes(operationName))) continue;
    if (candidate.fileResults?.some(item => item.operation === operationName)) continue;
    const operation = candidate.operations.get(operationName);
    if (operation !== undefined && operation.capability === capability && operation.access === 'read' && operation.encoding === valueFormat) return candidate;
  }
  return undefined;
}

interface Provider {
  readonly target: PluginData;
  readonly schema: ReadySchema;
}
interface ReadExchangeOptions {
  readonly fence?: NonNullable<ParticipantContext['fence']>;
  readonly policyFailed?: () => void;
  readonly declaredFailure?: (error: ParticipantError) => Error;
  readonly executing?: (statement: string | undefined) => void;
  readonly machineFailure?: (code: string, message: string) => Error;
  readonly participantFailure?: (error: ParticipantError) => {readonly code: string; readonly message: string; readonly details?: JsonValue};
  readonly extendParticipantDeadline?: boolean;
  readonly transactionLost?: () => never;
}

async function readyProvider(store: AppStore, target: PluginData): Promise<Provider> {
  const schema = store.pluginSchema(target.pluginId);
  if (schema === undefined || schema.kind !== 'ready') {
    throw new ParticipantError('capability_unavailable', `目标插件 ${target.pluginId} 数据未就绪。`);
  }
  return {target, schema};
}

/** Runs another plugin's declared read operation on the caller's open
 * transaction. Core switches the SQLite authorizer to the provider's read
 * policy for the provider's statements and leaves it removed afterwards: the
 * caller's own policy is restored where the caller invoked its participant. */
export async function invokeNestedRead(
  host: NestedReadHost,
  chain: readonly string[],
  db: Connection,
  store: AppStore,
  capability: string,
  operationName: string,
  payload: JsonValue,
  signal: AbortSignal | undefined,
  depth: number,
  valueFormat?: 'exact-json',
  transactionLost?: () => never,
): Promise<JsonValue> {
  if (depth > 2) throw new ParticipantError('plugin_call_depth_exceeded', '跨插件调用深度超过上限。');
  if (valueFormat === undefined) transportJson(payload, 1);
  const target = await findReadProvider(host, chain, capability, operationName, valueFormat);
  if (target === undefined) {
    throw new ParticipantError('capability_unavailable', `未找到提供只读能力 ${capability}/${operationName} 的已启用插件。`);
  }
  const provider = await readyProvider(store, target);
  // One deadline bounds both waiting for the provider's slot and its execution.
  const deadline = Date.now() + host.deadlineMs;
  const waiting = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    const stop = (): void => {
      waiting.abort();
      reject(signal?.aborted
        ? new ParticipantError('plugin_call_cancelled', '跨插件只读调用已取消。')
        : new ParticipantError('plugin_call_timeout', '提供只读能力的插件正忙，未在期限内响应。'));
    };
    timer = setTimeout(stop, Math.max(1, deadline - Date.now()));
    if (signal !== undefined) {onAbort = stop; signal.addEventListener('abort', stop, {once: true});}
  });
  expired.catch(() => undefined);
  const settled = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort);
  };
  const run = host.slot(provider.target.packageKey).run(async slot => {
    // A queued call that lost its deadline never touches the connection.
    if (waiting.signal.aborted) throw new ParticipantError('plugin_call_timeout', '跨插件只读调用已过期。');
    settled();
    let backend = slot.backend;
    if (backend === undefined || !backend.usable) {
      await backend?.[Symbol.asyncDispose]();
      slot.backend = undefined;
      backend = slot.backend = await PluginBackend.start(host.catalog, provider.target, undefined, undefined,
        owner => {slot.backend = owner;});
    }
    // An unclean failure leaves the provider between frames, so only a provider
    // that reported its own failure may serve a later call.
    let reported = false;
    try {
      return await serveRead(host, chain, db, store, provider, backend, operationName, payload, signal, depth, deadline, valueFormat,
        () => {reported = true;}, {...(transactionLost === undefined ? {} : {transactionLost})});
    } catch (cause) {
      if (!(cause instanceof ParticipantError) || !reported) slot.backend?.end();
      throw cause;
    }
  });
  run.catch(() => undefined);
  try {return await Promise.race([run, expired]);}
  finally {settled();}
}

/** Transaction-neutral read exchange, shared by nested calls and a Core-owned
 * read scope whose backend slot has already been acquired. */
export async function serveRead(
  host: NestedReadHost,
  chain: readonly string[],
  db: Connection,
  store: AppStore,
  provider: Provider,
  backend: PluginBackend,
  operationName: string,
  payload: JsonValue,
  signal: AbortSignal | undefined,
  depth: number,
  deadline: number,
  valueFormat: 'exact-json' | undefined,
  reported: () => void,
  options: ReadExchangeOptions = {},
): Promise<JsonValue> {
  const {target, schema} = provider;
  await target.ensureStatements?.();
  const policy: PluginDataPolicy = {
    prefix: target.prefix, mode: 'operation', access: 'read',
    objects: schema.objects, hostTriggers: [...schema.hostTriggers, ...(schema.hostCtes ?? [])],
    reads: target.reads, references: schema.references,
  };
  const nextChain = [...chain, target.pluginId];
  const id = depth === 0 ? 'read' : `nested-${depth}`;
  const maxDeadline = deadline + 125_000;
  const setPolicy = async (value: PluginDataPolicy | null): Promise<void> => {
    try {await db.pluginPolicy!(value);} catch (cause) {options.policyFailed?.(); throw cause;}
  };
  const requireTransaction = (): void => {
    if (!db.inTransaction) {
      backend.end();
      if (options.transactionLost !== undefined) options.transactionLost();
      throw new ParticipantError('plugin_data_transaction_lost', '插件只读调用的事务已意外结束。');
    }
  };
  requireTransaction();
  await setPolicy(policy);
  try {
    await backend.send({type: 'operation', id, operation: operationName, access: 'read', payload: transportJson(payload, target.backendProtocol!)}, signal);
    for (let executed = 0; ; ) {
      const message = await backend.receive(deadline, signal);
      requireTransaction();
      if (message.type === 'fail' || message.type === 'complete') {
        if (message.id !== id) throw options.machineFailure?.('plugin_backend_protocol_invalid', '目标插件后台响应协议无效。') ?? new ParticipantError('plugin_backend_protocol_invalid', '目标插件后台响应协议无效。');
        if (message.type === 'complete') {
          reported();
          if (valueFormat === undefined) transportJson(message.result, 1);
          return message.result;
        }
        reported();
        if (message.error.details !== undefined && valueFormat === undefined) transportJson(message.error.details, 1);
        const failure = new ParticipantError(message.error.code, message.error.message, message.error.details);
        throw options.declaredFailure?.(failure) ?? failure;
      }
      if (message.type === 'ready' || message.id !== id || message.sequence !== executed) {
        throw options.machineFailure?.('plugin_backend_protocol_invalid', '目标插件后台响应协议无效。') ?? new ParticipantError('plugin_backend_protocol_invalid', '目标插件后台响应协议无效。');
      }
      if (++executed > STATEMENT_LIMIT) throw options.machineFailure?.('plugin_backend_statement_limit', '跨插件操作语句超限。') ?? new ParticipantError('plugin_backend_statement_limit', '跨插件操作语句超限。');
      if (message.type === 'notifyDelete') {
        await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_data_statement_unavailable', message: depth === 0 ? '只读操作不能发送删除通知。' : '只读调用不能发送删除通知。'}}, signal);
        continue;
      }
      if (message.type === 'execute') {
        const statement = target.statements.get(message.statement);
        if (statement === undefined || statement.grant().access === 'write') {
          await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_data_statement_unavailable', message: depth === 0 ? '语句未声明，或只读操作请求了写入语句。' : '语句未声明，或只读调用请求了写入语句。'}}, signal);
          continue;
        }
        try {
          options.executing?.(message.statement);
          const result = await executeOnConnection(db, statement, {id: statement.grant().id, version: statement.grant().version, arguments: message.arguments}, 'read', true);
          requireTransaction();
          await backend.send({type: 'result', id, sequence: message.sequence, result}, signal);
          options.executing?.(undefined);
        } catch (cause) {
          requireTransaction();
          // Reported like the caller's own statements; the provider decides how to fail.
          if (!(cause instanceof StatementError)) throw cause;
          const denied = cause.sqliteExtendedCode !== undefined && (cause.sqliteExtendedCode & 0xff) === 23;
          await backend.send({type: 'error', id, sequence: message.sequence, error: {
            code: denied ? 'plugin_data_denied' : cause.code,
            message: denied ? '插件只能访问自己的数据。' : cause.message,
            details: transportJson(cause.toJSON() as JsonValue, target.backendProtocol!),
          }}, signal);
          options.executing?.(undefined);
        }
        continue;
      }
      if (message.type !== 'participant') {
        throw options.machineFailure?.('plugin_backend_protocol_invalid', '目标插件后台响应协议无效。') ?? new ParticipantError('plugin_backend_protocol_invalid', '目标插件后台响应协议无效。');
      }
      if (!target.participants.includes(message.participant)) {
        await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_participant_denied', message: `插件未声明 Core 参与者：${message.participant}。`}}, signal);
        continue;
      }
      await setPolicy(null);
      const participantStart = Date.now();
      let output: JsonValue;
      try {
        if (valueFormat === undefined) transportJson(message.payload, 1);
        output = await host.participants.invoke({
          pluginId: target.pluginId, packageKey: target.packageKey, operationAccess: 'read', submissionKinds: target.submissionKinds.map(kind => kind.kind), db, store,
          ...(options.fence === undefined ? {} : {fence: options.fence}),
          ...(signal === undefined ? {} : {signal}),
          ...(host.revealFiles === undefined ? {} : {revealFiles: host.revealFiles}),
          invokePluginRead: (capability, operation, nested, valueFormat) => {
            if (valueFormat !== undefined && (target.backendProtocol !== 2 || target.operations.get(operationName)?.encoding !== 'exact-json')) throw new ParticipantError('plugin_transport_encoding_mismatch', '当前操作不支持精确编码。');
            return invokeNestedRead(host, nextChain, db, store, capability, operation, nested, signal, depth + 1, valueFormat, options.transactionLost);
          },
          probePluginRead: (capability, operation, valueFormat) => {
            if (valueFormat !== undefined && (target.backendProtocol !== 2 || target.operations.get(operationName)?.encoding !== 'exact-json')) throw new ParticipantError('plugin_transport_encoding_mismatch', '当前操作不支持精确编码。');
            return findReadProvider(host, nextChain, capability, operation, valueFormat).then(found => found !== undefined);
          },
        }, message.participant, message.action, message.payload);
        if (valueFormat === undefined) transportJson(output, 1);
        output = transportJson(output, target.backendProtocol!);
      } catch (cause) {
        requireTransaction();
        await setPolicy(policy);
        if (!(cause instanceof ParticipantError)) throw cause;
        if (options.extendParticipantDeadline) deadline = Math.min(maxDeadline, deadline + Date.now() - participantStart);
        await backend.send({type: 'error', id, sequence: message.sequence, error: options.participantFailure?.(cause) ?? {code: cause.code, message: cause.message}}, signal);
        continue;
      }
      requireTransaction();
      await setPolicy(policy);
      if (options.extendParticipantDeadline) deadline = Math.min(maxDeadline, deadline + Date.now() - participantStart);
      await backend.send({type: 'participantResult', id, sequence: message.sequence, result: output}, signal);
    }
  } finally {await setPolicy(null);}
}

/** The backend protocol carries plain JSON numbers. */
export function transportJson(value: JsonValue, version: 1 | 2): JsonValue {
  return version === 2 ? value : plainJson(value);
}

/** Protocol 1 only supports JSON numbers that can be represented safely. */
export function plainJson(value: JsonValue): BackendJson {
  // JSON.stringify would silently turn negative zero into positive zero.
  if (typeof value === 'number' && Object.is(value, -0))
    throw new ParticipantError('plugin_backend_value_unsafe', '插件协议无法无损传输负零。');
  if (typeof value === 'bigint') {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))
      throw new ParticipantError('plugin_backend_value_unsafe', '插件请求中的整数超出安全范围。');
    return Number(value);
  }
  if (Array.isArray(value)) return value.map(plainJson);
  if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plainJson(item)]));
  return value as BackendJson;
}
function isJsonObject(value: JsonValue): value is {readonly [key: string]: JsonValue} {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
