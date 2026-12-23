/** The only owner of plugin backend slots (lock Level 4).
 *
 * Core's lock hierarchy is acquired in one direction only:
 *
 *   L1 `AppStore.contentIo` -> L2 SQL-free leaf locks (environment, credentials,
 *   catalog) -> L3 `DatabaseGuard` -> L4 `BackendSlot(caller)` ->
 *   L4 `BackendSlot(nested provider)` ...
 *
 * `BackendSlot` is private to this module, so no other code can enter a slot
 * without going through one of the four entries below, each of which acquires
 * its locks in that order, bounds every wait with a deadline and releases in
 * reverse order. The environment resolver only sees paths (no `AppStore`,
 * no `Connection`), so it cannot borrow SQL while a slot is held. */
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import type {ContentAccessToken, ContentLease} from '../storage/content-access.mts';
import type {DatabaseGuard} from '../data-interface/database.mts';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {PluginBackend} from './backend.mts';
import type {PluginData} from './declaration.mts';
import {PluginDataError} from './errors.mts';
import type {RequestFileLease} from './file-results/lease.mts';
import {MAX_NESTED_READ_DEPTH} from './limits.mts';
import {ParticipantError} from './participants/index.mts';

/** The SQL-free environment a backend starts with (Level 2). */
export type BackendEnvironmentResolver = (pluginId: string) => Promise<ReadonlyMap<string, string>>;

/** The file-result state of one slot, visible to the file-result exchange. */
export interface FileResultOwner {
  readonly backend: PluginBackend | undefined;
  fileLease: RequestFileLease | undefined;
}

/** The Level 3 guard of one transactional slot. `release` may end it early
 * (for example before file cleanup); the scheduler closes it otherwise. */
export interface ConnectionLease {
  readonly guard: DatabaseGuard;
  release(): Promise<void>;
}

export interface TransactionalSlot {
  readonly connection: ConnectionLease;
  readonly guard: DatabaseGuard;
  readonly backend: PluginBackend;
  /** Present when the operation asked for content access (Level 1, shared). */
  readonly content: ContentAccessToken | undefined;
  readonly files: FileResultOwner;
}

export interface TransactionalSlotOptions {
  readonly signal: AbortSignal | undefined;
  /** Bounds waiting for every lock; execution keeps its own deadline. */
  readonly acquireDeadlineMs: number;
  readonly contentAccess: boolean;
  /** File-result calls fail before borrowing SQL if an earlier file cleanup
   * on the same slot was never confirmed. */
  readonly requireCleanFileLease?: boolean;
}

export interface NestedReadSlotOptions {
  readonly signal: AbortSignal | undefined;
  readonly deadlineMs: number;
  readonly depth: number;
}

export interface PureTransformSlotOptions {
  /** Already bounded by the caller's deadline; the scheduler bounds it again. */
  readonly signal: AbortSignal;
  readonly deadlineMs: number;
  readonly cancelled: () => Error;
  /** The package does not belong to the confirmed startup selection. */
  readonly unselected: () => Error;
}

/** A pure-transform failure whose backend cleanup was not confirmed. */
export class BackendCleanupUnconfirmed extends Error {
  constructor(readonly original: unknown, readonly cleanup: unknown) {
    super('plugin_backend_cleanup_unconfirmed', {cause: original});
    this.name = 'BackendCleanupUnconfirmed';
  }
}

/** One package's backend, used by one operation at a time. */
class BackendSlot implements FileResultOwner {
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

const NEEDS_ENVIRONMENT = Symbol('needs-environment');

/** Refuses a nested read beyond the maximum chain depth. */
export function assertNestedReadDepth(depth: number): void {
  if (depth > MAX_NESTED_READ_DEPTH) throw new ParticipantError('plugin_call_depth_exceeded', '跨插件调用深度超过上限。');
}

function bounded(signal: AbortSignal | undefined, deadlineMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(deadlineMs, 2_147_483_647)));
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

export class PluginBackendScheduler {
  private readonly slots = new Map<string, BackendSlot>();
  private stopped = false;
  constructor(private readonly catalog: RuntimePluginCatalog, private readonly environment: BackendEnvironmentResolver) {}

  /** L2 environment -> (L1 content read) -> L3 guard -> L4 slot, released in
   * reverse. `afterRelease` runs once L4 and L3 are released while L1 is still
   * held, for content a reply reads after its transaction (binary results). */
  async withTransactionalSlot<Value, Result = Value>(store: AppStore, data: PluginData, options: TransactionalSlotOptions,
    use: (slot: TransactionalSlot) => Promise<Value>, afterRelease?: (value: Value) => Promise<Result>): Promise<Result> {
    this.requireRunning();
    const waiting = bounded(options.signal, options.acquireDeadlineMs);
    const failure = (phase: string) => (): PluginDataError => options.signal?.aborted
      ? new PluginDataError('plugin_backend_cancelled', '插件操作已取消。', 'notStarted')
      : new PluginDataError('plugin_data_lock_timeout', '插件数据连接或后台进程繁忙，未在期限内取得。', 'notStarted',
        {packageKey: data.packageKey, phase});
    const slot = this.slot(data.packageKey);
    let environment: ReadonlyMap<string, string> | undefined;
    let content: ContentLease | undefined;
    try {
      // L2: SQL-free and resolved before any other lock of this operation.
      if (!slot.backend?.usable) environment = await this.environment(data.pluginId);
      if (waiting.aborted) throw failure('environment')();
      // L1: shared content access, before the connection.
      if (options.contentAccess) {
        try {content = await store.contentRead(waiting);}
        catch (cause) {if (waiting.aborted) throw failure('content')(); throw cause;}
      }
      for (;;) {
        if (options.requireCleanFileLease === true && slot.fileLease !== undefined) {
          throw new PluginDataError('plugin_file_cleanup_unconfirmed', '旧请求文件尚未确认清理，本次未取得数据库连接。', 'notStarted');
        }
        // L3
        const guard = await acquireConnection(store, waiting, failure('connection'));
        let released = false;
        const connection: ConnectionLease = {guard, async release() {if (released) return; released = true; await guard.close();}};
        let value: Value | typeof NEEDS_ENVIRONMENT;
        try {
          // L4
          value = await slot.run(async current => {
            if (!current.backend?.usable) {
              if (environment === undefined) return NEEDS_ENVIRONMENT;
              await this.restart(current, data, environment);
            }
            return use({connection, guard, backend: current.backend!, content: content?.value, files: current});
          }, {signal: waiting, cancelled: failure('slot')});
        } finally {await connection.release();}
        if (value !== NEEDS_ENVIRONMENT) {
          return afterRelease === undefined ? value as unknown as Result : await afterRelease(value);
        }
        // The backend ended after the first check; L1 -> L2 keeps the order.
        environment = await this.environment(data.pluginId);
      }
    } finally {content?.release();}
  }

  /** Enters a provider's slot inside the caller's open transaction. The caller
   * proves it holds L3 by passing its connection; the chain only grows. */
  async withNestedReadSlot<Value>(proof: {readonly db: Connection}, chain: readonly string[], provider: PluginData,
    options: NestedReadSlotOptions, use: (backend: PluginBackend) => Promise<Value>): Promise<Value> {
    this.requireRunning();
    void proof.db;
    assertNestedReadDepth(options.depth);
    if (chain.includes(provider.pluginId)) throw new ParticipantError('plugin_call_cycle', '跨插件只读调用不能回到调用链上的插件。');
    const waiting = bounded(options.signal, options.deadlineMs);
    const cancelled = (): ParticipantError => options.signal?.aborted
      ? new ParticipantError('plugin_call_cancelled', '跨插件只读调用已取消。')
      : new ParticipantError('plugin_call_timeout', '提供只读能力的插件正忙，未在期限内响应。');
    const slot = this.slot(provider.packageKey);
    let environment = slot.backend?.usable ? undefined : await this.environment(provider.pluginId);
    for (;;) {
      if (waiting.aborted) throw cancelled();
      const value = await slot.run(async current => {
        if (!current.backend?.usable) {
          if (environment === undefined) return NEEDS_ENVIRONMENT;
          await this.restart(current, provider, environment);
        }
        return use(current.backend!);
      }, {signal: waiting, cancelled});
      if (value !== NEEDS_ENVIRONMENT) return value;
      environment = await this.environment(provider.pluginId);
    }
  }

  /** A host-only phase without SQL: the callback sees only the backend. A
   * failure ends the backend so the next call starts a clean process. */
  async withPureTransformSlot<Value>(data: PluginData, options: PureTransformSlotOptions,
    use: (backend: PluginBackend, signal: AbortSignal) => Promise<Value>): Promise<Value> {
    this.requireRunning();
    const signal = bounded(options.signal, options.deadlineMs);
    const selected = await this.catalog.discoverSelection();
    if (!selected.complete || !selected.listing.packages.some(value => value.packageKey === data.packageKey)) throw options.unselected();
    if (signal.aborted) throw options.cancelled();
    const slot = this.slot(data.packageKey);
    let environment = slot.backend?.usable ? undefined : await this.environment(data.pluginId);
    for (;;) {
      if (signal.aborted) throw options.cancelled();
      const value = await slot.run(async current => {
        let backend = current.backend;
        try {
          if (signal.aborted) throw options.cancelled();
          if (backend === undefined || !backend.usable) {
            if (environment === undefined) return NEEDS_ENVIRONMENT;
            await backend?.[Symbol.asyncDispose]();
            current.backend = undefined;
            backend = await PluginBackend.start(this.catalog, data, environment, signal,
              owner => {backend = owner; current.backend = owner;});
            current.backend = backend;
          }
          return await use(backend, signal);
        } catch (cause) {
          if (backend !== undefined) {
            backend.end();
            try {
              await backend[Symbol.asyncDispose]();
              if (current.backend === backend) current.backend = undefined;
            } catch (cleanup) {throw new BackendCleanupUnconfirmed(cause, cleanup);}
          }
          throw cause;
        }
      }, {signal, cancelled: options.cancelled});
      if (value !== NEEDS_ENVIRONMENT) return value;
      environment = await this.environment(data.pluginId);
    }
  }

  /** Refuses new work, then ends every backend concurrently after its running operation. */
  async shutdownAll(): Promise<void> {
    this.stopped = true;
    const results = await Promise.allSettled([...this.slots.values()].map(slot => slot.run(async current => {
      await current.fileLease?.close(); current.fileLease = undefined;
      const backend = current.backend; await backend?.shutdown(); current.backend = undefined;
    })));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason);
    if (failures.length > 0) throw new AggregateError(failures, 'plugin_data_shutdown_failed');
  }

  private requireRunning(): void {
    if (this.stopped) throw new PluginDataError('plugin_data_stopping', '应用正在关闭，插件操作未执行。', 'notStarted');
  }

  private async restart(slot: BackendSlot, data: PluginData, environment: ReadonlyMap<string, string>): Promise<void> {
    await slot.backend?.[Symbol.asyncDispose]();
    slot.backend = undefined;
    slot.backend = await PluginBackend.start(this.catalog, data, environment, undefined, owner => {slot.backend = owner;});
  }

  private slot(packageKey: string): BackendSlot {
    let slot = this.slots.get(packageKey);
    if (slot === undefined) {slot = new BackendSlot(); this.slots.set(packageKey, slot);}
    return slot;
  }
}

/** Waits for the single SQL guard within `signal`; a guard granted after the
 * wait ended is closed at once instead of being leaked. */
async function acquireConnection(store: AppStore, signal: AbortSignal, failure: () => Error): Promise<DatabaseGuard> {
  if (signal.aborted) throw failure();
  let aborted = false;
  let rejectWaiting!: (cause: Error) => void;
  const interrupted = new Promise<never>((_resolve, reject) => {rejectWaiting = reject;});
  const onAbort = (): void => {aborted = true; rejectWaiting(failure());};
  signal.addEventListener('abort', onAbort, {once: true});
  const pending = store.connection();
  void pending.then(guard => {if (aborted) void guard.close().catch(() => undefined);}, () => undefined);
  try {
    const guard = await Promise.race([pending, interrupted]);
    if (aborted || signal.aborted) {
      await guard.close().catch(() => undefined);
      throw failure();
    }
    return guard;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
