import {createHash, randomUUID} from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {DataResult} from '@research-assistant/workbench-backend-sdk/data';
import {MAX_PLUGIN_BACKEND_FRAME_BYTES, PluginBackendProtocolError} from '@research-assistant/workbench-backend-sdk/plugin-backend';
import {executeOnConnection, PluginDataError as StatementError} from '../data-interface/plugin-resources.mts';
import type {DatabaseGuard} from '../data-interface/database.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {EmbeddingAccess} from '../ai/embedding.mts';
import type {Connection} from '../storage/connection.mts';
import type {PluginDataPolicy} from '../storage/plugin-data-policy.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {PluginBackend} from './backend.mts';
import {loadPluginData, type PluginData} from './declaration.mts';
import {notifyDeleteListeners} from './delete-notifications.mts';
import type {PluginSchemaStatus} from './migrations.mts';
import {PluginDataError, PluginDeclaredError} from './errors.mts';
import type {PreparationObservations} from '../agent/context-session/label-questions.mts';
import {CORE_BINARY_RESULT_TOKEN_KEY, createDefaultParticipantRegistry, ParticipantError, type ParticipantContext, type PluginParticipantRegistry} from './participants/index.mts';
import {BackendSlot, findReadProvider, invokeNestedRead, serveRead, transportJson, type NestedReadHost} from './nested-read.mts';
import {PluginBackgroundWork} from './background-work.mts';
import type {PluginReadSelection, PluginReadScope} from './read-scope.mts';
import {runPureTransform} from './pure-transform.mts';
import {exchangeFileResult} from './file-results/exchange.mts';
import {ModelTransformError, type ModelTransformCall} from './model-transforms.mts';
/** Limits of one plugin transaction. Other writes wait while it runs. */
import {OPERATION_DEADLINE_MS, RECEIPT_LIMIT, STATEMENT_LIMIT} from './limits.mts';
export {OPERATION_DEADLINE_MS, RECEIPT_LIMIT, STATEMENT_LIMIT};
// Internal, provisional limits only. File-result admission remains closed;
// these limits do not establish parity with an unbounded legacy operation.
const FILE_RESULT_LIMITS = Object.freeze({inputBytes: 64 * 1024 * 1024, outputBytes: 64 * 1024 * 1024, deadlineMs: OPERATION_DEADLINE_MS});

export interface PluginOperationRequest {
  readonly packageKey: string;
  readonly capability: string;
  readonly operation: string;
  readonly payload: JsonValue;
  /** Required only for an operation that declares exact JSON values. */
  readonly valueFormat?: 'exact-json';
  /** Required for a write; a retry with the same id returns the first result. */
  readonly requestId?: string;
  readonly signal?: AbortSignal;
  readonly preparationObservations?: PreparationObservations;
}

export type PluginOperationResult =
  | {readonly kind: 'json'; readonly value: JsonValue}
  | {readonly kind: 'bytes'; readonly bytes: Uint8Array};

/** Resolves the MCP credential document of one plugin's backend, the same kind
 * of store the Agent's configured MCP servers use. */
export interface BackendCredentialResolver {
  resolveMcp(handle: string): Promise<{expose(): string}>;
}

/** Runs the operations plugins declare. Core opens the transaction, installs
 * the plugin's authorization and executes the statements its backend asks
 * for; the plugin process never holds the connection. */
export class PluginDataService implements AsyncDisposable {
  readonly backgroundWork = new PluginBackgroundWork(this);
  private store: AppStore | undefined;
  private readonly declarations = new Map<string, Promise<PluginData | undefined>>();
  private readonly backends = new Map<string, BackendSlot>();
  private readonly participants: PluginParticipantRegistry;
  private stopping = false;
  private stopped = false;
  constructor(private readonly catalog: RuntimePluginCatalog,
    private readonly options: {
      readonly deadlineMs?: number;
      readonly participants?: PluginParticipantRegistry;
      readonly revealFiles?: (directory: string, paths: readonly string[]) => Promise<void>;
      /** The environment one package's backend starts with, such as its
       * workspace directory. Plugin ids stay data; nothing is hard-coded here. */
      readonly backendEnvironment?: (pluginId: string, store: AppStore) => Promise<Record<string, string>> | Record<string, string>;
    } = {}) {
    this.participants = options.participants ?? createDefaultParticipantRegistry();
  }

  /** Resolves the backend credential after the credential store is opened; a
   * backend whose credential is missing starts without it. */
  setBackendCredentialResolver(resolver: BackendCredentialResolver | undefined): void {this.backendCredentials = resolver;}
  private backendCredentials: BackendCredentialResolver | undefined;
  setEmbeddingAccess(embedding: EmbeddingAccess | undefined): void {this.embeddingAccess = embedding;}
  private embeddingAccess: EmbeddingAccess | undefined;

  /** The environment one backend starts with: what the assembly declared, plus
   * the MCP secret under the backend's own handle, if the store has one. */
  private async backendEnvironment(pluginId: string): Promise<ReadonlyMap<string, string>> {
    const entries = new Map<string, string>();
    const store = this.store;
    if (store !== undefined && this.options.backendEnvironment !== undefined) {
      for (const [key, value] of Object.entries(await this.options.backendEnvironment(pluginId, store))) entries.set(key, value);
    }
    if (this.backendCredentials !== undefined) {
      try {entries.set('RESEARCH_ASSISTANT_MCP_SECRET', (await this.backendCredentials.resolveMcp(`mcp:plugin-backend/${pluginId}`)).expose());}
      catch {/* No credential is registered for this backend; its channel reports what is missing. */}
    }
    return entries;
  }

  /** The store opened with these packages' schemas. */
  attach(store: AppStore): void {this.store = store;}

  /** Undefined when the package declares no data. Failures are not cached. */
  declaration(packageKey: string, discovered?: import('../runtime-plugins/index.mts').RuntimePluginPackage,
    options?: {readonly lazyResources?: boolean}): Promise<PluginData | undefined> {
    let loading = this.declarations.get(packageKey);
    if (loading === undefined) {
      loading = (discovered !== undefined && discovered.packageKey === packageKey
        ? Promise.resolve(discovered) : this.catalog.package(packageKey))
        .then(package_ => loadPluginData(this.catalog, package_, options));
      this.declarations.set(packageKey, loading);
      loading.catch(() => this.declarations.delete(packageKey));
    }
    if (options?.lazyResources !== true) {
      return loading.then(async data => {
        if (data !== undefined) {
          await data.ensureMigrations?.();
          await data.ensureStatements?.();
        }
        return data;
      });
    }
    return loading;
  }

  /** Whether the package serves `operation` under `capability`. */
  async serves(packageKey: string, capability: string, operation: string): Promise<boolean> {
    const declared = (await this.declaration(packageKey, undefined, {lazyResources: true}))?.operations.get(operation);
    return declared !== undefined && declared.capability === capability;
  }

  /** Host-only prompt/parse phases; no connection, policy or receipt is opened. */
  runModelTransform(request: ModelTransformCall): Promise<JsonValue> {
    return runPureTransform({catalog: this.catalog, deadlineMs: this.options.deadlineMs ?? OPERATION_DEADLINE_MS,
      declaration: key => this.declaration(key, undefined, {lazyResources: true}), slot: key => this.slot(key), environment: id => this.backendEnvironment(id),
      available: data => {
        if (this.stopping || this.stopped) throw new ModelTransformError('plugin_model_transform_stopping', '应用正在关闭，模型变换未执行。');
        const schema = this.store?.pluginSchema(data.pluginId);
        if (schema?.kind !== 'ready') throw new ModelTransformError('plugin_model_transform_unavailable', '插件尚未在本次启动中准备就绪。', {packageKey: data.packageKey});
      }}, request);
  }

  async run(request: PluginOperationRequest): Promise<JsonValue> {
    const result = await this.runOperation(request, false, false);
    if (result.kind !== 'json') {
      throw new PluginDataError('plugin_data_storage_error', '插件操作返回了意外的二进制结果。', 'notStarted');
    }
    return result.value;
  }
  /** Dispatches an operation that may resolve to either JSON or Core-owned
   * native binary bytes (for top-level read operations via `core.content-objects`). */
  async runTransport(request: PluginOperationRequest): Promise<PluginOperationResult> {
    return this.runOperation(request, false, request.valueFormat === undefined);
  }
  /** Only the background owner may invoke its registered phase operations. */
  async runBackgroundPhase(request: PluginOperationRequest): Promise<JsonValue> {
    const result = await this.runOperation(request, true, false);
    if (result.kind !== 'json') {
      throw new PluginDataError('plugin_data_storage_error', '后台工作阶段返回了意外的二进制结果。', 'notStarted');
    }
    return result.value;
  }
  private async runOperation(request: PluginOperationRequest, background: boolean, allowBinaryResult: boolean): Promise<PluginOperationResult> {
    if (this.stopped || (this.stopping && !background)) throw new PluginDataError('plugin_data_stopping', '应用正在关闭，插件操作未执行。', 'notStarted');
    const store = this.store;
    if (store === undefined) throw new PluginDataError('plugin_data_unavailable', '数据库尚未就绪。', 'notStarted');
    const data = await this.declaration(request.packageKey, undefined, {lazyResources: true});
    const operation = data?.operations.get(request.operation);
    if (data === undefined || operation === undefined || operation.capability !== request.capability)
      throw new PluginDataError('plugin_operation_unavailable', '插件包没有声明此操作。', 'notStarted',
        {packageKey: request.packageKey, capability: request.capability, operation: request.operation});
    const phase = data.backgroundWork?.some(item => [item.start,item.advance,item.inspect].includes(request.operation)) ?? false;
    const fileResult = data.fileResults?.find(item => item.operation === request.operation && item.capability === request.capability);
    if (data.modelTransforms?.some(item => [item.prepare, item.parse].includes(request.operation)))
      throw new PluginDataError('plugin_operation_unavailable', '模型变换阶段不能作为数据操作调用。', 'notStarted');
    if (phase !== background) throw new PluginDataError('plugin_operation_unavailable', '当前入口不能调用此操作。', 'notStarted');
    if (operation.encoding !== request.valueFormat)
      throw new PluginDataError('plugin_transport_encoding_mismatch', '操作声明的编码与请求不匹配。', 'notStarted', {operation: request.operation});
    if (request.valueFormat === undefined && data.backendProtocol === 2) {
      try {transportJson(request.payload, 1);} catch (cause) {
        if (cause instanceof ParticipantError) throw new PluginDataError(cause.code, cause.message, 'notStarted');
        throw cause;
      }
    }
    const schema = store.pluginSchema(data.pluginId);
    if (schema === undefined) throw new PluginDataError('plugin_data_not_migrated', '插件数据未在本次启动时准备，请重启应用。', 'notStarted', {pluginId: data.pluginId});
    if (schema.kind === 'refused') throw schema.error;
    if (fileResult !== undefined && store.pluginDataPackageKey(data.pluginId) !== data.packageKey)
      throw new PluginDataError('plugin_file_operation_unavailable', '文件结果不属于本次启动中唯一确认的插件包。', 'notStarted', {packageKey: data.packageKey});
    if (operation.access === 'write' && (typeof request.requestId !== 'string' || request.requestId.length === 0 || request.requestId.length > 128))
      throw new PluginDataError('plugin_operation_request_id_required', '写入操作需要请求标识。', 'notStarted', {operation: request.operation});
    if (fileResult !== undefined) {
      return this.slot(request.packageKey).run(async slot => {
        if (slot.fileLease !== undefined)
          throw new PluginDataError('plugin_file_cleanup_unconfirmed', '旧请求文件尚未确认清理。', 'notStarted');
        let backend = slot.backend;
        if (backend === undefined || !backend.usable) {
          await backend?.[Symbol.asyncDispose]();
          slot.backend = undefined;
          backend = slot.backend = await PluginBackend.start(this.catalog, data, await this.backendEnvironment(data.pluginId), undefined,
            owner => {slot.backend = owner;});
        }
        await data.ensureStatements?.();
        return {kind: 'json', value: await exchangeFileResult(this.catalog, slot, store, data, schema, fileResult, request, FILE_RESULT_LIMITS)};
      }, request.signal === undefined ? undefined : {signal: request.signal,
        cancelled: () => new PluginDataError('plugin_backend_cancelled', '插件操作已取消。', 'notStarted')});
    }
    await data.ensureStatements?.();
    if (operation.access === 'write') await store.ensureNoteProjectionReady();
    const stagedBinaryResults = allowBinaryResult && !background && operation.access === 'read' && request.valueFormat === undefined
      ? new Map<string, () => Promise<Uint8Array>>()
      : undefined;
    const stageBinaryResult = stagedBinaryResults === undefined ? undefined : (reader: () => Promise<Uint8Array>): string => {
      const token = randomUUID();
      stagedBinaryResults.set(token, reader);
      return token;
    };
    const result = await this.withConnectionAndSlot(store, data, request.signal, async (guard, backend) => {
      const host = this.host, chain = [data.pluginId];
      const invokePluginRead: NonNullable<ParticipantContext['invokePluginRead']> = (capability, opName, nestedPayload, valueFormat) => {
        if (valueFormat !== undefined && (data.backendProtocol !== 2 || request.valueFormat !== 'exact-json')) throw new ParticipantError('plugin_transport_encoding_mismatch', '当前操作不支持精确编码。');
        return invokeNestedRead(host, chain, guard.raw, store, capability, opName, nestedPayload, request.signal, 1, valueFormat,
          () => transactionLost(guard,backend));
      };
      const probePluginRead: NonNullable<ParticipantContext['probePluginRead']> = (capability, opName, valueFormat) => {
        if (valueFormat !== undefined && (data.backendProtocol !== 2 || request.valueFormat !== 'exact-json')) throw new ParticipantError('plugin_transport_encoding_mismatch', '当前操作不支持精确编码。');
        return findReadProvider(host, chain, capability, opName, valueFormat).then(target => target !== undefined);
      };
      return transact(guard, store, this.participants, backend, data, schema, operation.access, request, this.options.deadlineMs ?? OPERATION_DEADLINE_MS, this.options.revealFiles, invokePluginRead, probePluginRead, this.embeddingAccess, stageBinaryResult);
    });
    if (stagedBinaryResults !== undefined && stagedBinaryResults.size > 0 && isJsonObject(result)) {
      const token = result[CORE_BINARY_RESULT_TOKEN_KEY];
      const reader = typeof token === 'string' ? stagedBinaryResults.get(token) : undefined;
      stagedBinaryResults.clear();
      if (reader !== undefined) {
        if (request.signal?.aborted) {
          throw new PluginDataError('plugin_backend_cancelled', '插件操作已取消。', 'notStarted');
        }
        try {
          const bytes = await reader();
          return {kind: 'bytes', bytes};
        } catch (cause) {
          if (cause instanceof ParticipantError) {
            const details = cause.details !== undefined && isJsonObject(cause.details)
              ? Object.fromEntries(Object.entries(cause.details).filter(([key]) => !['code', 'message', 'outcome'].includes(key)))
              : cause.details === undefined ? {} : {details: cause.details};
            throw new PluginDeclaredError(cause.code, cause.message, details);
          }
          throw cause;
        }
      }
    }
    stagedBinaryResults?.clear();
    return {kind: 'json', value: result};
  }

  /** Reserve SQL before the selected provider slot to prevent AB-BA deadlocks
   * with cross-plugin nested reads. A Core caller may perform a standalone read,
   * then read again inside its own transaction. */
  async withReadScope<Value>(selection: PluginReadSelection, use: (scope: PluginReadScope) => Promise<Value>): Promise<Value> {
    if (this.stopped || this.stopping) throw new PluginDataError('plugin_data_stopping', '应用正在关闭，插件操作未执行。', 'notStarted');
    const store = this.store;
    if (store === undefined) throw new PluginDataError('plugin_data_unavailable', '数据库尚未就绪。', 'notStarted');
    const data = await this.declaration(selection.packageKey, undefined, {lazyResources: true}), operation = data?.operations.get(selection.operation);
    if (data === undefined || operation === undefined || operation.access !== 'read' || operation.capability !== selection.capability)
      throw new PluginDataError('plugin_operation_unavailable', '插件包没有声明此只读操作。', 'notStarted');
    if (data.backgroundWork?.some(item => [item.start,item.advance,item.inspect].includes(selection.operation)))
      throw new PluginDataError('plugin_operation_unavailable', '后台工作阶段不能作为普通只读操作调用。', 'notStarted');
    if (data.modelTransforms?.some(item => [item.prepare,item.parse].includes(selection.operation)))
      throw new PluginDataError('plugin_operation_unavailable', '模型变换阶段不能作为普通只读操作调用。', 'notStarted');
    if (data.fileResults?.some(item => item.operation === selection.operation))
      throw new PluginDataError('plugin_operation_unavailable', '文件结果操作不能用于普通只读作用域。', 'notStarted');
    if (operation.encoding !== selection.valueFormat)
      throw new PluginDataError('plugin_transport_encoding_mismatch', '操作声明的编码与请求不匹配。', 'notStarted');
    const schema = store.pluginSchema(data.pluginId);
    if (schema === undefined) throw new PluginDataError('plugin_data_not_migrated', '插件数据未在本次启动时准备，请重启应用。', 'notStarted');
    if (schema.kind === 'refused') throw schema.error;
    return this.withConnectionAndSlot(store, data, selection.signal, async (guard, scopedBackend) => {
      let active = true, pending: Promise<JsonValue> | undefined;
      try {
        const exchange = (payload: JsonValue, inside: boolean): Promise<JsonValue> => {
          if (!active || pending !== undefined || guard.raw.inTransaction !== inside)
            return Promise.reject(new PluginDataError('plugin_read_scope_invalid', '只读作用域已关闭、正忙或事务状态不符。', 'notStarted'));
          const task = (async () => {
            if (selection.valueFormat === undefined && data.backendProtocol === 2) {
              try {transportJson(payload, 1);} catch (cause) {
                if (cause instanceof ParticipantError) throw new PluginDataError(cause.code, cause.message, 'notStarted');
                throw cause;
              }
            }
            const backend = scopedBackend;
            const host = this.host, chain = [data.pluginId];
            const invoke: NonNullable<ParticipantContext['invokePluginRead']> = (capability, op, nested, format) => {
              if (format !== undefined && (data.backendProtocol !== 2 || selection.valueFormat !== 'exact-json'))
                throw new ParticipantError('plugin_transport_encoding_mismatch', '当前操作不支持精确编码。');
              return invokeNestedRead(host, chain, guard.raw, store, capability, op, nested, selection.signal, 1, format,
                () => transactionLost(guard,backend));
            };
            const probe: NonNullable<ParticipantContext['probePluginRead']> = (capability, op, format) => {
              if (format !== undefined && (data.backendProtocol !== 2 || selection.valueFormat !== 'exact-json'))
                throw new ParticipantError('plugin_transport_encoding_mismatch', '当前操作不支持精确编码。');
              return findReadProvider(host, chain, capability, op, format).then(target => target !== undefined);
            };
            if (!inside) return transact(guard, store, this.participants, backend, data, schema, 'read', {...selection, payload},
              this.options.deadlineMs ?? OPERATION_DEADLINE_MS, this.options.revealFiles, invoke, probe);
            let executing: string | undefined;
            try {
              const fence = guard.fence();
              const value = await serveRead(host, [], guard.raw, store, {target: data, schema}, backend,
                selection.operation, payload, selection.signal, 0, Date.now() + (this.options.deadlineMs ?? OPERATION_DEADLINE_MS),
                selection.valueFormat, () => {}, {...(fence === undefined ? {} : {fence}), policyFailed: () => guard.requireRecovery(),
                  transactionLost: () => transactionLost(guard,backend), declaredFailure: error => new PluginDeclaredError(error.code, error.message,
                  error.details !== undefined && isJsonObject(error.details) ? Object.fromEntries(Object.entries(error.details).filter(([key]) => !['code', 'message', 'outcome'].includes(key)))
                    : error.details === undefined ? {} : {details: error.details}), executing: statement => {executing = statement;},
                  machineFailure: code => {backend.end(); return backend.failure(code, code === 'plugin_backend_statement_limit' ? '插件操作执行的语句超过上限。' : '插件后台进程的请求不符合协议。');},
                  participantFailure: error => participantFailure(error, selection.valueFormat, data.backendProtocol!), extendParticipantDeadline: true});
              return responseValue(value, selection.valueFormat);
            } catch (cause) {
              if (cause instanceof PluginDataError) throw cause;
              throw operationFailure(cause, backend, data, 'read', executing);
            }
          })();
          pending = task;
          void task.finally(() => {if (pending === task) pending = undefined;}).catch(() => undefined);
          return task;
        };
        return await use({db: guard.raw, read: payload => exchange(payload, false), readIn: payload => exchange(payload, true),
          requireRecovery: () => guard.requireRecovery()});
      } finally {
        active = false;
        await pending?.catch(() => undefined);
        try {if (guard.raw.inTransaction) await guard.raw.exec('rollback');}
        catch (cause) {guard.requireRecovery(); throw storageFailure('plugin_data_storage_error', 'rollback', cause, 'unknown');}
      }
    });
  }

  /** Acquires `store.connection()` with cancellation support before entering any
   * plugin `BackendSlot`. Keeping `store.connection()` strictly outer to every
   * `BackendSlot` eliminates AB-BA deadlocks when one plugin performs a nested
   * read into another plugin that also has concurrent top-level requests. */
  private async acquireConnection(store: AppStore, signal: AbortSignal | undefined): Promise<DatabaseGuard> {
    if (signal === undefined) return store.connection();
    const cancelled = () => new PluginDataError('plugin_backend_cancelled', '插件操作已取消。', 'notStarted');
    if (signal.aborted) throw cancelled();
    let aborted = false;
    let rejectWaiting!: (cause: Error) => void;
    const interrupted = new Promise<never>((_resolve, reject) => {rejectWaiting = reject;});
    const onAbort = (): void => {aborted = true; rejectWaiting(cancelled());};
    signal.addEventListener('abort', onAbort, {once: true});
    const pending = store.connection();
    void pending.then(guard => {
      if (aborted) void guard.close().catch(() => undefined);
    }, () => undefined);
    try {
      const guard = await Promise.race([pending, interrupted]);
      if (aborted || signal.aborted) {
        await guard.close().catch(() => undefined);
        throw cancelled();
      }
      return guard;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private async withConnectionAndSlot<Value>(
    store: AppStore,
    data: PluginData,
    signal: AbortSignal | undefined,
    action: (guard: DatabaseGuard, backend: PluginBackend) => Promise<Value>,
  ): Promise<Value> {
    const cancelled = () => new PluginDataError('plugin_backend_cancelled', '插件操作已取消。', 'notStarted');
    const waiting = signal === undefined ? undefined : {signal, cancelled};
    let environment: ReadonlyMap<string, string> | undefined;
    for (;;) {
      if (signal?.aborted) throw cancelled();
      if (environment === undefined && !this.backends.get(data.packageKey)?.backend?.usable) {
        // Environment resolution may itself borrow SQL, so it runs before
        // acquiring the connection guard.
        environment = await this.backendEnvironment(data.pluginId);
        if (signal?.aborted) throw cancelled();
      }
      const guard = await this.acquireConnection(store, signal);
      let needEnvironment = false;
      try {
        const result = await this.slot(data.packageKey).run(async slot => {
          let backend = slot.backend;
          if (backend === undefined || !backend.usable) {
            if (environment === undefined) {
              needEnvironment = true;
              return undefined as unknown as Value;
            }
            await backend?.[Symbol.asyncDispose]();
            slot.backend = undefined;
            backend = slot.backend = await PluginBackend.start(this.catalog, data, environment, undefined,
              owner => {slot.backend = owner;});
          }
          return await action(guard, backend);
        }, waiting);
        if (!needEnvironment) return result;
      } finally {
        await guard.close();
      }
    }
  }

  private slot(packageKey: string): BackendSlot {
    let slot = this.backends.get(packageKey);
    if (slot === undefined) {slot = new BackendSlot(); this.backends.set(packageKey, slot);}
    return slot;
  }

  private get host(): NestedReadHost {
    return {
      catalog: this.catalog, participants: this.participants, deadlineMs: this.options.deadlineMs ?? OPERATION_DEADLINE_MS,
      ...(this.options.revealFiles === undefined ? {} : {revealFiles: this.options.revealFiles}),
      declaration: packageKey => this.declaration(packageKey, undefined, {lazyResources: true}),
      slot: packageKey => this.slot(packageKey),
    };
  }

  /** Waits for running operations, then ends every backend. */
  async shutdown(): Promise<void> {
    this.stopping = true;
    await this.backgroundWork.shutdown();
    this.stopped = true;
    const failures: unknown[] = [];
    for (const slot of this.backends.values()) {
      try {await slot.run(async current => {
        await current.fileLease?.close(); current.fileLease = undefined;
        const backend = current.backend; await backend?.shutdown(); current.backend = undefined;
      });} catch (cause) {failures.push(cause);}
    }
    if (failures.length > 0) throw new AggregateError(failures, 'plugin_data_shutdown_failed');
  }
  [Symbol.asyncDispose](): Promise<void> {return this.shutdown();}
}

function payloadDigest(operation: string, payload: JsonValue): string {
  return createHash('sha256').update(encodeCanonicalJsonValue({operation, payload})).digest('hex');
}
function storageFailure(code: string, phase: string, cause: unknown, outcome: 'notStarted' | 'rolledBack' | 'unknown'): PluginDataError {
  return new PluginDataError(code, outcome === 'unknown' ? '插件数据的提交结果未确认，请重新载入后核对。' : '插件数据操作失败。', outcome,
    {phase, databaseError: SafeDatabaseError.sql(phase, cause).toJSON()}, {cause});
}
function transactionLost(guard: DatabaseGuard, backend: PluginBackend): never {
  guard.requireRecovery(); backend.end();
  throw new PluginDataError('plugin_data_storage_error', '插件数据事务已意外结束，结果未确认。', 'unknown', {phase: 'transaction'});
}
/** Validate ordinary results without changing safe JSON number categories. */
function responseValue(value: JsonValue, valueFormat: PluginOperationRequest['valueFormat']): JsonValue {
  if (valueFormat === undefined) try {transportJson(value, 1);} catch (cause) {
    if (cause instanceof ParticipantError) throw new PluginDataError(cause.code, cause.message, 'rolledBack');
    throw cause;
  }
  return value;
}

async function transact(guard: DatabaseGuard, store: AppStore, participants: PluginParticipantRegistry, backend: PluginBackend, data: PluginData, schema: Extract<PluginSchemaStatus, {kind: 'ready'}>, access: 'read' | 'write', request: PluginOperationRequest, deadlineMs: number, revealFiles?: (directory: string, paths: readonly string[]) => Promise<void>, invokePluginRead?: ParticipantContext['invokePluginRead'], probePluginRead?: ParticipantContext['probePluginRead'], embeddingAccess?: EmbeddingAccess, stageBinaryResult?: ParticipantContext['stageBinaryResult']): Promise<JsonValue> {
  const db = guard.raw;
  if (db.pluginPolicy === undefined) throw new PluginDataError('plugin_data_policy_unavailable', '当前数据库连接不能限制插件语句。', 'notStarted');
  const digest = payloadDigest(request.operation, request.payload);
  try {await db.exec(access === 'write' ? 'begin immediate' : 'begin deferred');}
  catch (cause) {throw storageFailure('plugin_data_storage_error', 'begin', cause, 'notStarted');}
  let policy = false;
  let transactionExpected = true;
  // SQLite can end a transaction itself (for example RAISE(ROLLBACK)). Once
  // that happens neither another plugin statement nor a receipt may run in
  // autocommit. The owner must recover before it can admit more work.
  const requireTransaction = (): void => {
    if (transactionExpected && !db.inTransaction) {
      transactionExpected = false;
      transactionLost(guard,backend);
    }
  };
  // The statement whose result Core is sending when its own side of the exchange fails.
  let executing: string | undefined;
  const rollback = async (): Promise<void> => {
    if (policy) {await db.pluginPolicy!(null); policy = false;}
    if (transactionExpected) {requireTransaction(); await db.exec('rollback'); transactionExpected = false;}
  };
  try {
    if (access === 'write') {
      const receipt = await db.get('select operation, payload_sha256, result_json from plugin_operation_receipts where plugin_id = ?1 and request_id = ?2', data.pluginId, request.requestId);
      if (receipt !== undefined) {
        await rollback();
        if (receipt.operation !== request.operation || receipt.payload_sha256 !== digest)
          throw new PluginDataError('plugin_operation_request_reused', '同一请求标识已用于其他内容。', 'notStarted', {requestId: request.requestId!});
        return responseValue(decodeJsonValue(new TextEncoder().encode(String(receipt.result_json))), request.valueFormat);
      }
    }
    // Host names include Core's own common table expressions for every statement;
    // the connection refuses a plugin statement that shadows one of them.
    const activePolicy: PluginDataPolicy = {prefix: data.prefix, mode: 'operation', access, objects: schema.objects,
      hostTriggers: [...schema.hostTriggers, ...(schema.hostCtes ?? [])], reads: data.reads, references: schema.references,
      ...(schema.hostFtsShadows === undefined ? {} : {hostFtsShadows: schema.hostFtsShadows})};
    await db.pluginPolicy(activePolicy); policy = true;
    const maxDeadline = Date.now() + deadlineMs + 125_000;
    let deadline = Date.now() + deadlineMs;
    const id = request.requestId ?? 'read';
    await backend.send({type: 'operation', id, operation: request.operation, access, payload: transportJson(request.payload, data.backendProtocol!)}, request.signal);
    for (let executed = 0; ; ) {
      const message = await backend.receive(deadline, request.signal);
      requireTransaction();
      if (message.type === 'fail' && message.id === id) {
        await rollback();
        // The plugin's own diagnostic fields stay at the top level of its error.
        const details = message.error.details === undefined ? undefined : responseValue(message.error.details, request.valueFormat);
        throw new PluginDeclaredError(message.error.code, message.error.message,
          details !== undefined && isJsonObject(details) ? Object.fromEntries(Object.entries(details).filter(([key]) => !['code', 'message', 'outcome'].includes(key)))
            : details === undefined ? {} : {details});
      }
      if (message.type === 'complete' && message.id === id) {
        const result = responseValue(message.result, request.valueFormat);
        await db.pluginPolicy(null); policy = false;
        requireTransaction();
        if (access === 'write') await recordReceipt(db, data.pluginId, request, digest, result);
        try {await db.exec('commit'); transactionExpected = false;}
        catch (cause) {
          if (db.inTransaction) {await db.exec('rollback'); transactionExpected = false; throw storageFailure('plugin_data_storage_error', 'commit', cause, 'rolledBack');}
          transactionExpected = false; guard.requireRecovery(); throw storageFailure('plugin_data_storage_error', 'commit', cause, 'unknown');
        }
        return result;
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
        catch (cause) {requireTransaction(); backend.end(); throw cause;}
        requireTransaction();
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
          // The fence of this transaction's admission, for the actions that settle receipts.
          const fence = guard.fence();
          responseValue(message.payload, request.valueFormat);
          participantOutput = await participants.invoke({
            pluginId: data.pluginId, packageKey: data.packageKey, operationAccess: access, submissionKinds: data.submissionKinds.map(kind => kind.kind), db, store,
            ...(embeddingAccess === undefined ? {} : {embedding: embeddingAccess}),
            ...(fence === undefined ? {} : {fence}),
            ...(request.signal === undefined ? {} : {signal: request.signal}),
            ...(request.preparationObservations === undefined ? {} : {preparationObservations: request.preparationObservations}),
            ...(revealFiles === undefined ? {} : {revealFiles}),
            ...(invokePluginRead === undefined ? {} : {invokePluginRead}),
            ...(probePluginRead === undefined ? {} : {probePluginRead}),
            ...(stageBinaryResult === undefined ? {} : {stageBinaryResult}),
          }, message.participant, message.action, message.payload);
          // Conversion belongs to the participant reply: a v1 caller may not
          // represent an exact v2 result, so return its declared failure.
          responseValue(participantOutput, request.valueFormat);
          participantOutput = transportJson(participantOutput, data.backendProtocol!);
        } catch (cause) {
          requireTransaction();
          if (cause instanceof ParticipantError) {
            // The backend cannot reply while Core runs the participant, so that
            // time is not counted against its deadline.
            deadline = Math.min(maxDeadline, deadline + (Date.now() - participantStart));
            await db.pluginPolicy(activePolicy); policy = true;
            await backend.send({type: 'error', id, sequence: message.sequence, error: {
              ...participantFailure(cause, request.valueFormat, data.backendProtocol!),
            }}, request.signal);
            continue;
          }
          backend.end();
          throw cause;
        }
        requireTransaction();
        deadline = Math.min(maxDeadline, deadline + (Date.now() - participantStart));
        await db.pluginPolicy(activePolicy); policy = true;
        await backend.send({type: 'participantResult', id, sequence: message.sequence, result: participantOutput}, request.signal);
        continue;
      }
      if (message.type !== 'execute' || message.id !== id || message.sequence !== executed) {
        backend.end(); throw backend.failure('plugin_backend_protocol_invalid', '插件后台进程的请求不符合协议。');
      }
      if (++executed > STATEMENT_LIMIT) {backend.end(); throw backend.failure('plugin_backend_statement_limit', '插件操作执行的语句超过上限。');}
      const statement = data.statements.get(message.statement);
      executing = message.statement;
      let result: DataResult;
      if (statement === undefined || (access === 'read' && statement.grant().access === 'write')) {
        await backend.send({type: 'error', id, sequence: message.sequence, error: {code: 'plugin_data_statement_unavailable',
          message: '语句未声明，或只读操作请求了写入语句。'}}, request.signal);
        continue;
      }
      try {
        result = await executeOnConnection(db, statement, {id: statement.grant().id, version: statement.grant().version, arguments: message.arguments},
          statement.grant().access, true);
      } catch (cause) {
        requireTransaction();
        if (!(cause instanceof StatementError)) throw cause;
        // SQLITE_AUTH: the plugin's authorization refused the statement.
        const denied = cause.sqliteExtendedCode !== undefined && (cause.sqliteExtendedCode & 0xff) === 23;
        await backend.send({type: 'error', id, sequence: message.sequence, error: {code: denied ? 'plugin_data_denied' : cause.code,
          message: denied ? '插件只能访问自己的数据。' : cause.message, details: transportJson(cause.toJSON() as JsonValue, data.backendProtocol!)}}, request.signal);
        continue;
      }
      requireTransaction();
      await backend.send({type: 'result', id, sequence: message.sequence, result}, request.signal);
      executing = undefined;
    }
  } catch (cause) {
    try {await rollback();}
    catch (rollbackCause) {guard.requireRecovery(); throw storageFailure('plugin_data_storage_error', 'rollback', rollbackCause, 'unknown');}
    if (cause instanceof PluginDataError) {
      if (cause.outcome === 'notStarted' && access === 'write') return Promise.reject(new PluginDataError(cause.code, cause.message, 'rolledBack', cause.details, {cause}));
      throw cause;
    }
    throw operationFailure(cause, backend, data, access, executing);
  }
}

function operationFailure(cause: unknown, backend: PluginBackend, data: PluginData, access: 'read' | 'write', executing?: string): Error {
    // Core could not finish its own side of the exchange, for example a result that does not
    // fit one frame. The backend is still waiting for that reply and would answer the next
    // operation with it; the next operation starts a new process instead.
    backend.end();
    if (cause instanceof ParticipantError && cause.code === 'plugin_backend_value_unsafe') {
      return new PluginDataError(cause.code, cause.message, access === 'write' ? 'rolledBack' : 'notStarted', {}, {cause});
    }
    if (cause instanceof PluginBackendProtocolError && cause.message === 'plugin_backend_frame_too_large') {
      return new PluginDataError('plugin_backend_frame_too_large', `语句结果超过后台传输的单帧上限（${MAX_PLUGIN_BACKEND_FRAME_BYTES / (1024 * 1024)} MiB）。`, 'rolledBack',
        {pluginId: data.pluginId, packageKey: data.packageKey, frameLimitBytes: MAX_PLUGIN_BACKEND_FRAME_BYTES, ...(executing === undefined ? {} : {statement: executing})}, {cause});
    }
    return storageFailure('plugin_data_storage_error', 'execute', cause, 'rolledBack');
}

function participantFailure(cause: ParticipantError, valueFormat: PluginOperationRequest['valueFormat'], protocol: 1 | 2): {code: string; message: string; details?: JsonValue} {
  let failure = cause, details: JsonValue | undefined;
  try {
    if (cause.details !== undefined && valueFormat === undefined) transportJson(cause.details, 1);
    details = cause.details === undefined ? undefined : transportJson(cause.details, protocol);
  } catch (conversion) {if (!(conversion instanceof ParticipantError)) throw conversion; failure = conversion;}
  return {code: failure.code, message: failure.message, ...(details === undefined ? {} : {details})};
}

async function recordReceipt(db: Connection, pluginId: string, request: PluginOperationRequest, digest: string, result: JsonValue): Promise<void> {
  await db.run("insert into plugin_operation_receipts (plugin_id, request_id, operation, payload_sha256, result_json, created_at) values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
    pluginId, request.requestId, request.operation, digest, new TextDecoder().decode(encodeJsonValue(result)));
  await db.run(`delete from plugin_operation_receipts where plugin_id = ?1 and request_id not in
    (select request_id from plugin_operation_receipts where plugin_id = ?1 order by created_at desc, request_id desc limit ${RECEIPT_LIMIT})`, pluginId);
}
