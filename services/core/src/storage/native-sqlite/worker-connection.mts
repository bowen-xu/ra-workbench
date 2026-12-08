import {AsyncLocalStorage} from 'node:async_hooks';
import {MessageChannel, type MessagePort, Worker} from 'node:worker_threads';
import type {Connection, IntegerMode, MutationResult} from '../connection.mts';
import type {SqlFunctionOptions} from '../sql-functions.mts';
import {sqlObservations, type SqlObservation} from '../sql-authorizer.mts';
import {pluginDataPolicy, type PluginDataPolicy} from '../plugin-data-policy.mts';
import type {OpenOptions} from './connection.mts';
import {NativeSqliteError, type SqlValue,type AuthorizerContext,type Authorization,type HookKind,type UpdateAction} from './types.mts';
import {record, number, mode, options as functionOptions, callbackTimeout,decodeFailure, type Command} from './worker-protocol.mts';
import {WorkerBackup, WorkerStatement} from './worker-cursors.mts';
import {row, rows, mutation} from './worker-values.mts';
import {workerCopy, restoreWorkerWire} from './worker-copy.mts';
import {sqlErrorMessages} from '../sql-error-messages.mts';
import {stat} from 'node:fs/promises';
import type {Account, SharedQuota, SharedReservation} from '@research-assistant/data-runtime';

type Scalar = (...args: never[]) => unknown;
interface Callback {readonly action:Scalar;readonly asynchronous:boolean}
type Row = Record<string, SqlValue>;
interface Pending {resolve(value: unknown): void; reject(cause: unknown): void; readonly causes: Map<number, unknown>}
interface Scope {active: boolean; tail: Promise<void>}
function scalarValue(value: unknown): value is SqlValue | undefined | boolean {
  return value === undefined || value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean' || value instanceof Uint8Array;
}
function authorizerContext(value:unknown):value is AuthorizerContext {
  return record(value)&&typeof value.code==='number'&&Number.isInteger(value.code)
    &&[value.argument1,value.argument2,value.database,value.accessor].every(item=>item===null||typeof item==='string');
}
function byteEstimate(value: unknown): bigint {
  if (typeof value === 'string') return BigInt(Buffer.byteLength(value));
  if (value instanceof Uint8Array) return BigInt(value.byteLength);
  if (value instanceof ArrayBuffer) return BigInt(value.byteLength);
  if (value instanceof DataView) return BigInt(value.byteLength);
  return 16n;
}
function mutationEstimate(command: Command): bigint | null {
  if (command.op === 'exec') return 65536n + BigInt(Buffer.byteLength(command.sql)) * 4n;
  if (command.op === 'run') return 65536n + (BigInt(Buffer.byteLength(command.sql)) + command.values.reduce<bigint>((total, value) => total + byteEstimate(value), 0n)) * 4n;
  if (command.op === 'statement' && command.action === 'run') return 65536n + command.values.reduce<bigint>((total, value) => total + byteEstimate(value), 0n) * 4n;
  return null;
}

/** Core retains its admission mutex; this owner serializes one worker connection. */
export class WorkerConnection implements Connection, AsyncDisposable {
  private readonly worker: Worker;
  private readonly replies: MessagePort;
  private readonly ready: Promise<void>;
  private readonly exited: Promise<number>;
  private readonly pending = new Map<number, Pending>();
  private readonly functions = new Map<number, Callback>();
  private readonly callbackJobs = new Set<Promise<void>>();
  private readonly callbackContext = new AsyncLocalStorage<{active:boolean}>();
  private readonly context = new AsyncLocalStorage<Scope>();
  private nextRequest = 0;
  private nextFunction = 0;
  private tail: Promise<void> = Promise.resolve();
  private configuration: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private physicalClosing = false;
  private fault: unknown;
  private isOpen = true;
  private transactionOpen = false;
  private total = 0n;
  private mode: IntegerMode;
  private readonly errorMessages: Set<string>;
  private readonly filename: string;
  private readonly extentAccount: Account | undefined;
  private readonly sharedQuota: SharedQuota | undefined;
  private constructor(filename: string, options: OpenOptions) {
    this.filename = filename; this.extentAccount = options.extentAccount; this.sharedQuota = options.sharedQuota;
    this.errorMessages = new Set(sqlErrorMessages(options.errorMessages ?? []));
    this.mode = options.integerMode ?? 'mixed';
    const channel = new MessageChannel(); this.replies = channel.port1;
    const extension = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
    const {extentAccount: _extentAccount, sharedQuota: _sharedQuota, ...workerOptions} = options;
    this.worker = new Worker(new URL(`./connection.worker${extension}`, import.meta.url), {workerData: {filename, options: {...workerOptions, integerMode: this.mode}, replies: channel.port2}, transferList: [channel.port2]});
    this.ready = new Promise((resolve, reject) => {
      this.worker.once('message', (value: unknown) => {if (record(value) && value.kind === 'ready') resolve(); else reject(new Error('SQLITE_WORKER_READY_INVALID'));});
      this.worker.once('error', reject);
      this.worker.once('exit', () => reject(new Error('SQLITE_WORKER_EXITED_BEFORE_READY')));
    });
    this.worker.on('message', (value: unknown) => this.receive(value));
    this.worker.on('error', cause => this.fail(cause));
    this.exited = new Promise(resolve => this.worker.once('exit', code => {
      if (!this.physicalClosing || code !== 0 || this.pending.size !== 0) this.fail(new Error('SQLITE_WORKER_EXITED'));
      resolve(code);
    }));
  }
  static async open(filename: string, options: OpenOptions): Promise<WorkerConnection> {
    const owner = new WorkerConnection(filename, options);
    try {await owner.ready; return owner;}
    catch (cause) {owner.replies.close(); await owner.worker.terminate(); await owner.exited; throw cause;}
  }
  get open(): boolean {return this.isOpen;}
  get inTransaction(): boolean {if (!this.open) throw new NativeSqliteError(21, 'closed'); return this.transactionOpen;}
  get integerMode(): IntegerMode {return this.mode;}
  get totalChanges(): number | bigint {
    if (!this.open) throw new NativeSqliteError(21, 'closed');
    if (this.mode === 'bigint') return this.total;
    if (this.total <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(this.total);
    if (this.mode === 'number') throw new RangeError('SQLITE_INTEGER_PRECISION_LOSS'); return this.total;
  }
  private fail(cause: unknown): void {
    this.fault ??= cause;
    for (const pending of this.pending.values()) pending.reject(cause);
    this.pending.clear();
  }
  private receive(value: unknown): void {
    if (!record(value) || value.kind === 'ready') return;
    if (value.kind === 'scalar') {this.scalar(value); return;}
    if (typeof value.id !== 'number') {this.fail(new Error('SQLITE_WORKER_RESPONSE_INVALID')); return;}
    const pending = this.pending.get(value.id); if (pending === undefined) return;
    this.pending.delete(value.id);
    if (typeof value.open !== 'boolean' || typeof value.inTransaction !== 'boolean' || (typeof value.totalChanges !== 'number' && typeof value.totalChanges !== 'bigint')) {pending.reject(new Error('SQLITE_WORKER_STATE_INVALID')); return;}
    this.isOpen = value.open; this.transactionOpen = value.inTransaction;
    this.total = BigInt(value.totalChanges);
    if (value.ok === true) pending.resolve(restoreWorkerWire(value.value));
    else pending.reject(decodeFailure(value.error, pending.causes, 0, this.errorMessages));
  }
  declareErrorMessages(messages: readonly string[]): Promise<void> {
    const declared = sqlErrorMessages(messages);
    return this.exclusive(async () => {
      const combined = sqlErrorMessages([...this.errorMessages, ...declared]);
      await this.send({op: 'errorMessages', messages: declared});
      for (const message of combined) this.errorMessages.add(message);
    });
  }
  private scalar(message: Record<string, unknown>): void {
    const job=this.completeScalar(message);
    this.callbackJobs.add(job);
    job.then(()=>{this.callbackJobs.delete(job);},cause=>{this.callbackJobs.delete(job);this.fail(cause);});
  }
  private async completeScalar(message: Record<string, unknown>): Promise<void> {
    if (typeof message.call !== 'number' || typeof message.job !== 'number' || typeof message.key !== 'number' || !Array.isArray(message.args) || !(message.signal instanceof SharedArrayBuffer) || message.signal.byteLength !== 4) {this.fail(new Error('SQLITE_WORKER_SCALAR_INVALID')); return;}
    const pending = this.pending.get(message.job), callback = this.functions.get(message.key), signal = new Int32Array(message.signal), restoredArgs = restoreWorkerWire(message.args);
    if (!Array.isArray(restoredArgs)) {this.fail(new Error('SQLITE_WORKER_SCALAR_INVALID')); return;}
    const args = restoredArgs;
    const scope={active:true};
    try {
      if (pending === undefined || callback === undefined) throw new Error('SQLITE_WORKER_SCALAR_MISSING');
      const returned:unknown=this.callbackContext.run(scope,()=>Reflect.apply(callback.action,undefined,args));
      const value:unknown=callback.asynchronous?await returned:returned;
      if (!scalarValue(value)) throw new TypeError('SQLITE_FUNCTION_RESULT_INVALID');
      this.replies.postMessage({call: message.call, ok: true, value: workerCopy(value)});
    } catch (cause) {
      pending?.causes.set(message.call, cause);
      this.replies.postMessage({call: message.call, ok: false});
    } finally {scope.active=false; Atomics.store(signal, 0, 1); Atomics.notify(signal, 0);}
  }
  private request(command: Command): Promise<unknown> {
    if (this.fault !== undefined) return Promise.reject(this.fault);
    return new Promise((resolve, reject) => {
      const id = this.nextRequest++;
      this.pending.set(id, {resolve, reject, causes: new Map()});
      try {this.worker.postMessage({id, command: workerCopy(command)});}
      catch (cause) {this.pending.delete(id); reject(cause);}
    });
  }
  private async send(command: Command): Promise<unknown> {await this.configuration; return this.request(command);}
  private schedule<T>(previous: Promise<void>, action: () => Promise<T>): Promise<T> {
    return previous.then(() => {
      const scope: Scope = {active: true, tail: Promise.resolve()};
      return this.context.run(scope, async () => {try {return await action();} finally {await scope.tail; scope.active = false;}});
    });
  }
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.callbackContext.getStore()?.active) throw new NativeSqliteError(21, 'callback_reentry');
    const parent = this.context.getStore();
    if (parent?.active) {const result = this.schedule(parent.tail, action); parent.tail = result.then(() => undefined, () => undefined); return result;}
    if (!this.open || this.closing !== undefined) return Promise.reject(new NativeSqliteError(21, 'closed'));
    const result = this.schedule(this.tail, action); this.tail = result.then(() => undefined, () => undefined); return result;
  }
  /** Internal cursor commands keep the same admission and worker queue. */
  execute(command: Command): Promise<unknown> {return this.exclusive(async () => {
    const account = this.extentAccount, estimate = mutationEstimate(command), reservation = account === undefined || estimate === null || this.filename === ':memory:' ? undefined : account.reserve(estimate, 'admission');
    let sharedReservation: SharedReservation | undefined;
    try {
      if (this.sharedQuota !== undefined && estimate !== null && this.filename !== ':memory:') sharedReservation = await this.sharedQuota.reserve(estimate, 'admission');
      const value = await this.send(command); await this.observeExtent(); return value;
    }
    finally {await sharedReservation?.close(); reservation?.close();}
  });}
  release(command: Command): Promise<void> {return this.closing ?? this.execute(command).then(() => undefined);}
  /** A file descriptor cannot be released while a failed worker might still
   * write it. A protocol fault can leave a live worker: this deliberately
   * remains pending until real exit, potentially indefinitely. Original close
   * may reject meanwhile; that rejection is not physical cleanup evidence. */
  async executeColumnStream(command: Extract<Command, {op: 'streamTextColumn'}>): Promise<unknown> {
    try {return await this.execute(command);}
    catch (cause) {
      if (this.fault !== undefined) await this.exited;
      throw cause;
    }
  }
  private configureCommand(command: Command): void {
    if (this.callbackContext.getStore()?.active) throw new NativeSqliteError(21, 'callback_reentry');
    if (!this.open || this.closing !== undefined) throw new NativeSqliteError(21, 'closed');
    this.configuration = this.configuration.then(async () => {await this.request(command);});
    // The next SQL operation or close observes the original registration error.
    this.configuration.catch(() => undefined);
  }
  private async observeExtent(): Promise<void> {
    const account = this.extentAccount, shared = this.sharedQuota; if ((account === undefined && shared === undefined) || this.filename === ':memory:') return;
    for (const suffix of ['', '-wal', '-shm']) {
      const filename = this.filename + suffix; let bytes: bigint;
      try {bytes = BigInt((await stat(filename)).size);}
      catch (cause) {if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') bytes = 0n; else throw cause;}
      account?.observe(filename, bytes); if (shared !== undefined) await shared.observe(filename, bytes);
    }
  }
  /** Reconcile a backup destination created by the physical worker. The
   * destination is outside this connection's normal DB/WAL/SHM filename set,
   * so it needs an explicit observation on the owning Node side. */
  async observeBackupDestination(filename: string): Promise<void> {
    const account = this.extentAccount;
    if (account !== undefined) for (const suffix of ['', '-wal', '-shm']) {
      const target = filename + suffix;
      try {account.observe(target, BigInt((await stat(target)).size));}
      catch (cause) {if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') account.observe(target, 0n); else throw cause;}
    }
    if (this.sharedQuota !== undefined) {
      for (const suffix of ['', '-wal', '-shm']) {
        const target = filename + suffix;
        try {await this.sharedQuota.observe(target, BigInt((await stat(target)).size));}
        catch (cause) {if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') await this.sharedQuota.observe(target, 0n); else throw cause;}
      }
    }
  }
  /** Reserve the complete currently available maintenance budget before a
   * physical backup step.  This also covers step(-1), whose native call may
   * copy the whole source in one bounded owner operation. */
  async reserveBackupMaintenance(): Promise<SharedReservation | undefined> {
    if (this.sharedQuota === undefined) return undefined;
    const usage = await this.sharedQuota.usage();
    const remaining = usage.hardLimitBytes - usage.managedFileExtentBytes - usage.reservedBytes;
    return this.sharedQuota.reserve(remaining > 0n ? remaining : 0n, 'maintenance');
  }
  configure(option: 'integerMode', value: IntegerMode): this;
  configure(option: 'busyTimeout', value: number): this;
  configure(option: 'integerMode' | 'busyTimeout', value: IntegerMode | number): this {
    if (option === 'integerMode') {const next = mode(value); this.configureCommand({op: 'configure', option, value: next}); this.mode = next;}
    else {if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2147483647) throw new RangeError('SQLITE_BUSY_TIMEOUT_INVALID'); this.configureCommand({op: 'configure', option, value});}
    return this;
  }
  function<F extends Scalar>(name: string, options: SqlFunctionOptions, callback: F): this {
    const key = this.nextFunction++;
    this.functions.set(key, {action:callback,asynchronous:false});
    this.configureCommand({op: 'function', key, name, arity: callback.length, options: functionOptions(options)});
    return this;
  }
  /** Explicit bridge for original callbacks whose worker remains blocked during a Node await. */
  asyncFunction<F extends Scalar>(name:string,options:SqlFunctionOptions,arity:number,callback:F,timeoutMs=30000):this {
    const timeout=callbackTimeout(timeoutMs),count=number(arity),key=this.nextFunction++;
    this.functions.set(key,{action:callback,asynchronous:true});
    this.configureCommand({op:'function',key,name,arity:count,options:functionOptions(options),callbackTimeoutMs:timeout});
    return this;
  }
  authorizer(callback:((context:AuthorizerContext)=>Authorization|Promise<Authorization>)|null,timeoutMs=30000):this {
    const timeout=callbackTimeout(timeoutMs);
    if(callback===null){this.configureCommand({op:'authorizer',key:null,callbackTimeoutMs:timeout});return this;}
    const key=this.nextFunction++;
    const action=(value:unknown)=>{
      if(!authorizerContext(value))throw new TypeError('SQLITE_WORKER_AUTHORIZER_INVALID');
      return callback(value);
    };
    this.functions.set(key,{action,asynchronous:true});
    this.configureCommand({op:'authorizer',key,callbackTimeoutMs:timeout});
    return this;
  }
  async exec(sql: string): Promise<void> {await this.execute({op: 'exec', sql});}
  /** The actual SQLite call waits for these callbacks, including Node awaits. */
  commitHook(callback: (() => boolean | Promise<boolean>) | null, timeoutMs = 30000): this {
    return this.configureHook('commit', callback, timeoutMs);
  }
  rollbackHook(callback: (() => void | Promise<void>) | null, timeoutMs = 30000): this {
    return this.configureHook('rollback', callback, timeoutMs);
  }
  updateHook(callback: ((action: UpdateAction, database: string, table: string, rowid: bigint) => void | Promise<void>) | null, timeoutMs = 30000): this {
    const action = callback === null ? null : (operation: unknown, database: unknown, table: unknown, rowid: unknown) => {
      if ((operation !== 'insert' && operation !== 'update' && operation !== 'delete') || typeof database !== 'string' || typeof table !== 'string' || typeof rowid !== 'bigint') throw new TypeError('SQLITE_WORKER_UPDATE_HOOK_INVALID');
      return callback(operation, database, table, rowid);
    };
    return this.configureHook('update', action, timeoutMs);
  }
  private configureHook(hook: HookKind, action: Scalar | null, timeoutMs: number): this {
    const timeout = callbackTimeout(timeoutMs);
    const key = action === null ? null : this.nextFunction++;
    if (key !== null && action !== null) this.functions.set(key, {action, asynchronous: true});
    this.configureCommand({op: 'hook', hook, key, callbackTimeoutMs: timeout});
    return this;
  }
  async get<T = Row>(sql: string, ...values: unknown[]): Promise<T | undefined> {return row<T>(await this.execute({op: 'get', sql, values}));}
  async all<T = Row>(sql: string, ...values: unknown[]): Promise<T[]> {return rows<T>(await this.execute({op: 'all', sql, values}));}
  async run(sql: string, ...values: unknown[]): Promise<MutationResult> {return mutation(await this.execute({op: 'run', sql, values}));}
  async prepare(sql: string, options?: {integerMode: IntegerMode}): Promise<WorkerStatement> {
    const value = await this.execute({op: 'prepare', sql, ...(options === undefined ? {} : {integerMode: mode(options.integerMode)})});
    if (!record(value) || !Array.isArray(value.columns) || typeof value.readonly !== 'boolean') throw new Error('SQLITE_WORKER_PREPARE_INVALID');
    const columns = value.columns.map((column: unknown) => {if (!record(column) || typeof column.name !== 'string') throw new Error('SQLITE_WORKER_COLUMN_INVALID'); return {name: column.name};});
    return new WorkerStatement(this, number(value.token), columns, value.readonly, number(value.parameterCount));
  }
  async *iterate(sql: string, ...values: unknown[]): AsyncIterableIterator<Row> {
    const statement = await this.prepare(sql);
    try {await statement.bind(...values); for (;;) {const row = await statement.get<Row>(); if (row === undefined) return; yield row;}}
    finally {await statement.finalize();}
  }
  transaction<T>(action: (connection: Connection) => Promise<T>, options?: {mode?: 'deferred' | 'immediate' | 'exclusive'}): Promise<T> {
    return this.exclusive(async () => {
      const mode = options?.mode ?? 'immediate';
      if (mode !== 'immediate' && mode !== 'deferred' && mode !== 'exclusive') throw new Error('SQLITE_TRANSACTION_MODE_INVALID');
      await this.exec('begin ' + mode);
      try {const value = await action(this); await this.exec('commit'); return value;}
      catch (cause) {if (this.inTransaction) try {await this.exec('rollback');} catch (cleanup) {throw new AggregateError([cause, cleanup], 'SQLITE_TRANSACTION_ROLLBACK_FAILED', {cause});} throw cause;}
    });
  }
  async observe(rules: readonly SqlObservation[] | null): Promise<void> {await this.execute({op: 'observe', rules: rules === null ? null : sqlObservations(rules)});}
  /** Evaluated inside the worker, without a callback to this thread. */
  async pluginPolicy(policy: PluginDataPolicy | null): Promise<void> {await this.execute({op: 'pluginPolicy', policy: policy === null ? null : pluginDataPolicy(policy)});}
  backup(filename: string, destinationName = 'main', sourceName = 'main', filenameIsDestination = true): WorkerBackup {
    if(destinationName!=='main'||sourceName!=='main'||typeof filenameIsDestination!=='boolean')throw new NativeSqliteError(21,'backup_options');
    return new WorkerBackup(this, filename,filenameIsDestination);
  }
  interrupt(): void {if (this.open && !this.physicalClosing) this.worker.postMessage({kind: 'interrupt'});}
  close(): Promise<void> {
    if (this.callbackContext.getStore()?.active) throw new NativeSqliteError(21, 'callback_reentry');
    if (this.closing !== undefined) return this.closing;
    if (this.context.getStore()?.active) return Promise.reject(new NativeSqliteError(21, 'close_inside_operation'));
    return this.closing = this.tail.then(async () => {
      const errors: unknown[] = [];
      // A timed-out physical call may leave an accepted Node callback running.
      // Its original owner must settle before connection close can be confirmed.
      await Promise.allSettled([...this.callbackJobs]);
      try {await this.configuration;} catch (cause) {errors.push(cause);}
      this.physicalClosing = true;
      await this.request({op: 'close'});
      if (await this.exited !== 0) throw new Error('SQLITE_WORKER_CLOSE_FAILED');
      this.replies.close(); this.functions.clear();
      this.callbackContext.disable(); this.context.disable();
      if (errors.length !== 0) throw new AggregateError(errors, 'SQLITE_WORKER_CONFIGURATION_FAILED');
    });
  }
  [Symbol.asyncDispose](): Promise<void> {return this.close();}
}
