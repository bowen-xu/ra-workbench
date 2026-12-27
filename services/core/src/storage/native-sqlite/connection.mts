import type {TypedSqlRow, TextColumnStreamResult} from '../connection.mts';
import {streamTextColumn} from './column-stream.mts';
import type {SqlStorageType} from '../sql-values.mts';
import {statementCounter, statementCount} from './statement-status.mts';
import {AsyncLocalStorage} from 'node:async_hooks';
import {stat} from 'node:fs/promises';
import koffi from 'koffi';
import {IoVfs} from './io-vfs.mts';
import {apiFor, asynchronous, Scalar, Authorizer, CommitHook, RollbackHook, UpdateHook, copyBytes, readText, type Api} from './api.mts';
import {NativeSqliteError, type FunctionOptions, type IntegerMode, type SqlValue, type AuthorizerContext, type Authorization, type HookKind, type UpdateAction} from './types.mts';
import {NativeBackup} from './backup.mts';
import {authorizer as observationAuthorizer} from './authorizer.mts';
import {authorizePluginData, type PluginDataPolicy} from '../plugin-data-policy.mts';
import {cteNames} from '../plugin-sql-ctes.mts';
import {sqlInputDiagnostic} from '../sql-input-error.mts';
import {sqlErrorMessages, sqlTriggerMessage} from '../sql-error-messages.mts';
import type {SqlObservation} from '../sql-authorizer.mts';
import type {Account, SharedQuota} from '@research-assistant/data-runtime';
export type Row = Record<string, SqlValue>;
export interface RunResult {readonly lastID: number | bigint; readonly changes: number}
export interface OpenOptions {readonly libraryPath: string; readonly readonly?: boolean; readonly integerMode?: IntegerMode; readonly errorMessages?: readonly string[]; readonly ioCounters?: SharedArrayBuffer; readonly extentAccount?: Account; readonly sharedQuota?: SharedQuota}
type Callback = ReturnType<typeof koffi.register>;
interface OperationScope {active: boolean; tail: Promise<void>}
const MIN = -(1n << 63n), MAX = (1n << 63n) - 1n;
function integer(value: bigint): bigint {if(value<MIN||value>MAX)throw new RangeError('SQLITE_INTEGER_OUT_OF_RANGE');return value;}
function sqlText(value: string): string {if(value.includes('\0')||!value.isWellFormed())throw new NativeSqliteError(21,'invalid_query');return value;}
function parameters(args: readonly unknown[]): readonly unknown[] | Record<string, unknown> {
  if(args.length===1&&Array.isArray(args[0]))return args[0];
  if(args.length===1&&typeof args[0]==='object'&&args[0]!==null&&Object.getPrototypeOf(args[0])===Object.prototype)return args[0] as Record<string,unknown>;
  return args;
}
function bindBytes(value: unknown): bigint {
  if (typeof value === 'string') return BigInt(Buffer.byteLength(value));
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || value instanceof DataView) return BigInt(value.byteLength);
  return 16n;
}

/** Owns one actual SQLite connection. All prepare/step/exec/close work is off
 * the JS thread; the existing Core mutex remains the admission authority. */
export class NativeConnection implements AsyncDisposable {
  readonly api: Api;
  readonly statements = new Set<NativeStatement>();
  readonly backups = new Set<NativeBackup>();
  private readonly context = new AsyncLocalStorage<OperationScope>();
  private tail: Promise<void> = Promise.resolve();
  private accepted = 0;
  private closing: Promise<void> | undefined;
  private callbacks: Callback[] = [];
  private callbackDepth = 0;
  private callbackFailure: {cause: unknown} | undefined;
  private currentAuthorizer: Callback | undefined;
  /** Names whose SQL runs with Core's privilege while a plugin policy is installed. */
  private pluginHostNames: ReadonlySet<string> | undefined;
  private pluginDeniedTables: readonly string[] | undefined;
  private readonly hooks = new Map<HookKind, Callback>();
  private mode: IntegerMode;
  private isOpen = true;
  private nativeClosing = false;
  private backupDestination: {totalChanges:number|bigint;inTransaction:boolean}|undefined;
  private readonly errorMessages = new Set<string>();
  private constructor(readonly filename: string, readonly handle: unknown, readonly libraryPath: string, mode: IntegerMode, private readonly ioVfs?: IoVfs, private readonly extentAccount?: Account) {this.api=apiFor(libraryPath);this.mode=mode;}
  static async open(filename: string, options: OpenOptions): Promise<NativeConnection> {
    const messages = sqlErrorMessages(options.errorMessages ?? []);
    const api=apiFor(options.libraryPath),output: unknown[]=[null];
    const ioVfs=options.ioCounters===undefined?undefined:new IoVfs(options.libraryPath,options.ioCounters);
    let status: number;
    try {status=await asynchronous(api.open,[sqlText(filename),output,(options.readonly?1:2|4)|0x10000,ioVfs?.name??null]);}
    catch(cause){ioVfs?.[Symbol.dispose]();throw cause;}
    const connection=new NativeConnection(filename,output[0],options.libraryPath,options.integerMode??'mixed',ioVfs,options.extentAccount);
    for (const message of messages) connection.errorMessages.add(message);
    try{connection.check(status,'open');connection.check(api.extendedResults(connection.handle,1),'extended_results');
      // The archived bundled engine uses modern ALTER propagation. Some system
      // builds default to legacy mode, leaving deployed triggers on renamed views.
      await connection.exec('pragma legacy_alter_table=off');
      return connection;}
    catch(cause){if(output[0]!=null)try{await connection.close();}catch(cleanup){throw new AggregateError([cause,cleanup],'SQLITE_OPEN_CLEANUP_FAILED',{cause});}else ioVfs?.[Symbol.dispose]();throw cause;}
  }
  get integerMode(): IntegerMode {return this.mode;}
  get totalChanges(): number | bigint {if(!this.open||this.nativeClosing)throw new NativeSqliteError(21,'closed');return this.backupDestination?.totalChanges??this.readInteger(this.api.totalChanges(this.handle));}
  get open(): boolean {return this.isOpen;}
  get inTransaction(): boolean {if(!this.open||this.nativeClosing)throw new NativeSqliteError(21,'closed');return this.backupDestination?.inTransaction??(this.api.autocommit(this.handle)===0);}
  configure(option: 'integerMode', value: IntegerMode): this;
  configure(option: 'busyTimeout', value: number): this;
  configure(option: 'integerMode'|'busyTimeout', value: IntegerMode|number): this {
    this.idle();
    if(option==='integerMode'){if(value!=='number'&&value!=='bigint'&&value!=='mixed')throw new TypeError('SQLITE_INTEGER_MODE_INVALID');this.mode=value;}
    else{if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>2147483647)throw new RangeError('SQLITE_BUSY_TIMEOUT_INVALID');this.check(this.api.busyTimeout(this.handle,value),'busy_timeout');}
    return this;
  }
  private idle(): void {if(this.backupDestination!==undefined)throw new NativeSqliteError(5,'backup_destination_busy');if(!this.open||this.closing!==undefined)throw new NativeSqliteError(21,'closed');if(this.accepted!==0||this.callbackDepth!==0)throw new NativeSqliteError(5,'connection_busy');}
  exclusive<T>(operation: ()=>Promise<T>, backup = false): Promise<T> {
    const action=()=>{if(this.backupDestination!==undefined&&!backup)throw new NativeSqliteError(5,'backup_destination_busy');return operation();};
    if(this.callbackDepth!==0)throw new NativeSqliteError(21,'callback_reentry');
    const parent = this.context.getStore();
    if (parent?.active) {
      const result = this.schedule(parent.tail, action);
      parent.tail = result.then(() => undefined, () => undefined);
      return result;
    }
    if(!this.open||this.closing!==undefined)return Promise.reject(new NativeSqliteError(21,'closed'));
    this.accepted++;
    const result=this.schedule(this.tail,action).finally(()=>{this.accepted--;});
    this.tail=result.then(()=>undefined,()=>undefined);return result;
  }
  private schedule<T>(previous: Promise<void>, action: () => Promise<T>): Promise<T> {
    return previous.then(() => {
      const scope: OperationScope = {active: true, tail: Promise.resolve()};
      return this.context.run(scope, async () => {
        try {return await action();}
        finally {await scope.tail; scope.active = false;}
      });
    });
  }
  check(status: number, operation: string): void {
    const ioFailure=this.ioVfs?.takeFailure();
    if(ioFailure!==undefined){this.callbackFailure??={cause:ioFailure};if(status===0)status=10;}
    if(status===0){this.checkCallbacks();return;}
    const cause=this.callbackFailure;this.callbackFailure=undefined;
    const extended: number = this.open && this.handle != null ? this.api.extended(this.handle) : status;
    // Some API misuse codes do not overwrite SQLite's last SQL error.
    const current = (extended & 255) === (status & 255);
    const input = current && status === 1 && operation === 'prepare' && cause === undefined
      ? sqlInputDiagnostic(this.api.errorMessage(this.handle)) : undefined;
    const triggerMessage = current && extended === 1811 && cause === undefined
      ? sqlTriggerMessage(extended, operation, this.api.errorMessage(this.handle), this.errorMessages) : undefined;
    throw new NativeSqliteError(current ? extended : status, operation,
      {...(cause === undefined ? {} : {cause: cause.cause}), ...(input === undefined ? {} : {input}), ...(triggerMessage === undefined ? {} : {triggerMessage})});
  }
  /** Notification hooks cannot veto a write. Report their failure after the
   * native call settles, without claiming that SQLite rolled the write back. */
  private checkCallbacks(): void {
    const failure = this.callbackFailure;
    this.callbackFailure = undefined;
    if (failure !== undefined) throw failure.cause;
  }
  declareErrorMessages(messages: readonly string[]): Promise<void> {
    const declared = sqlErrorMessages(messages);
    return this.exclusive(async () => {
      const combined = sqlErrorMessages([...this.errorMessages, ...declared]);
      for (const message of combined) this.errorMessages.add(message);
    });
  }
  readInteger(value: bigint|number, mode: IntegerMode = this.mode): number|bigint {
    const exact=BigInt(value);if(mode==='bigint')return exact;
    if(exact>=BigInt(Number.MIN_SAFE_INTEGER)&&exact<=BigInt(Number.MAX_SAFE_INTEGER))return Number(exact);
    if(mode==='number')throw new RangeError('SQLITE_INTEGER_PRECISION_LOSS');return exact;
  }
  exec(sql: string): Promise<void> {return this.exclusive(async()=>{const query=sqlText(sql),reservation=this.extentAccount===undefined?undefined:this.extentAccount.reserve(65536n+BigInt(Buffer.byteLength(query))*4n,'admission');try{this.callbackFailure=undefined;this.check(await asynchronous(this.api.exec,[this.handle,query,null,null,null]),'exec');await this.observeExtent();}finally{reservation?.close();}});}
  async prepare(sql: string, options?: {integerMode: IntegerMode}): Promise<NativeStatement> {return this.exclusive(async()=>{this.refuseShadowingCtes(sql);const output:unknown[]=[null];this.callbackFailure=undefined;this.check(await asynchronous(this.api.prepare,[this.handle,sqlText(sql),-1,output,null]),'prepare');if(output[0]==null)throw new NativeSqliteError(21,'empty_statement');const statement=new NativeStatement(this,output[0],options?.integerMode);this.statements.add(statement);return statement;});}
  get<T=Row>(sql: string,...args: unknown[]): Promise<T|undefined> {return this.exclusive(async()=>{const statement=await this.prepare(sql);try{await statement.bind(...args);return await statement.get<T>();}finally{await statement.finish();}});}
  all<T=Row>(sql: string,...args: unknown[]): Promise<T[]> {return this.exclusive(async()=>{const statement=await this.prepare(sql);try{await statement.bind(...args);return await statement.all<T>();}finally{await statement.finish();}});}
  run(sql: string,...args: unknown[]): Promise<RunResult> {return this.exclusive(async()=>{const query=sqlText(sql),reservation=this.extentAccount===undefined?undefined:this.extentAccount.reserve(65536n+(BigInt(Buffer.byteLength(query))+args.reduce<bigint>((total,value)=>total+bindBytes(value),0n))*4n,'admission');try{const statement=await this.prepare(query);try{await statement.bind(...args);return await statement.runWithAdmission(args,false);}finally{await statement.finish();}}finally{reservation?.close();}});}
  async *iterate(sql: string, ...values: unknown[]): AsyncIterableIterator<Row> {
    const statement = await this.prepare(sql);
    try {await statement.bind(...values); for (;;) {const row = await statement.get(); if (row === undefined) return; yield row;}}
    finally {await statement.finalize();}
  }
  transaction<T>(action:(connection:NativeConnection)=>Promise<T>, options?: {mode?: 'deferred' | 'immediate' | 'exclusive'}): Promise<T> {
    return this.exclusive(async()=>{await this.exec(options?.mode==='deferred'?'begin deferred':options?.mode==='exclusive'?'begin exclusive':'begin immediate');try{const value=await action(this);await this.exec('commit');return value;}catch(cause){if(this.inTransaction)try{await this.exec('rollback');}catch(cleanup){throw new AggregateError([cause,cleanup],'SQLITE_TRANSACTION_ROLLBACK_FAILED',{cause});}throw cause;}});
  }
  function<F extends (...args:never[])=>unknown>(name: string, options: FunctionOptions, implementation: F): this {
    return this.registerFunction(name, options, implementation.length, implementation);
  }
  /** Internal worker registration keeps the original callback arity. */
  registerFunction<F extends (...args:never[])=>unknown>(name: string, options: FunctionOptions, arity: number, implementation: F): this {
    this.idle();
    const callback=koffi.register((context:unknown,argc:number,argv:unknown)=>{
      this.callbackDepth++;
      try{const pointers:unknown=argc===0?[]:koffi.decode(argv,koffi.array('void*',argc));if(!Array.isArray(pointers))throw new NativeSqliteError(20,'function_arguments');const args=pointers.map(pointer=>this.value(pointer));this.result(context,Reflect.apply(implementation,undefined,args));}
      catch(cause){this.callbackFailure??={cause};this.api.resultError(context,'SQLITE_FUNCTION_FAILED',-1);}
      finally{this.callbackDepth--;}
    },koffi.pointer(Scalar));
    const flags=1|(options.deterministic?0x800:0)|(options.innocuous?0x200000:0)|(options.directOnly!==false?0x80000:0);
    // Retain replaced scalar slots too: already compiled statements may still
    // reference them. Physical connection close precedes unregistering slots.
    try{this.check(this.api.createFunction(this.handle,sqlText(name),options.varargs?-1:arity,flags,null,callback,null,null,null),'function');this.callbacks.push(callback);}
    catch(cause){koffi.unregister(callback);throw cause;}return this;
  }
  private value(pointer: unknown): SqlValue {
    switch(this.api.valueType(pointer)){
      case 1:return this.readInteger(this.api.valueInteger(pointer));case 2:return this.api.valueReal(pointer);
      case 3:{const bytes=this.api.valueText(pointer);return readText(bytes,this.api.valueBytes(pointer));}
      case 4:{const bytes=this.api.valueBlob(pointer);return copyBytes(bytes,this.api.valueBytes(pointer));}
      case 5:return null;default:throw new NativeSqliteError(20,'function_argument');
    }
  }
  private result(context: unknown, value: unknown): void {
    if(value===null||value===undefined){this.api.resultNull(context);return;}
    if(typeof value==='bigint'){this.api.resultInteger(context,integer(value));return;}
    if(typeof value==='boolean'){this.api.resultInteger(context,value?1n:0n);return;}
    if(typeof value==='number'){if(Number.isInteger(value)&&Number.isFinite(value))this.api.resultInteger(context,integer(BigInt(value)));else this.api.resultReal(context,value);return;}
    if(typeof value==='string'){if(!value.isWellFormed())throw new TypeError('SQLITE_TEXT_INVALID');const bytes=Buffer.from(value+'\0');this.api.resultText(context,bytes,bytes.length-1,-1,1);return;}
    if(value instanceof Uint8Array){if(value.length===0)this.check(this.api.resultEmptyBlob(context,0),'result_blob');else this.api.resultBlob(context,value,value.length,-1);return;}
    throw new TypeError('SQLITE_FUNCTION_RESULT_INVALID');
  }
  authorizer(callback: ((context:AuthorizerContext)=>Authorization)|null): this {
    this.idle();let registered:Callback|undefined;
    if(callback!==null)registered=koffi.register((_data:unknown,code:number,argument1:string|null,argument2:string|null,database:string|null,accessor:string|null)=>{
      this.callbackDepth++;try{const decision=callback({code,argument1,argument2,database,accessor});if(decision==='allow')return 0;if(decision==='ignore')return 2;if(decision==='deny')return 1;throw new TypeError('SQLITE_AUTHORIZATION_INVALID');}
      catch(cause){this.callbackFailure??={cause};return 1;}finally{this.callbackDepth--;}
    },koffi.pointer(Authorizer));
    try{this.check(this.api.setAuthorizer(this.handle,registered??null,null),'authorizer');}
    catch(cause){if(registered!==undefined)koffi.unregister(registered);throw cause;}
    if(this.currentAuthorizer!==undefined)koffi.unregister(this.currentAuthorizer);this.currentAuthorizer=registered;return this;
  }
  commitHook(callback: (() => boolean) | null): this {
    this.idle();
    const registered = callback === null ? undefined : koffi.register(() => {
      this.callbackDepth++;
      try {
        const veto = callback();
        if (typeof veto !== 'boolean') throw new TypeError('SQLITE_COMMIT_HOOK_RESULT_INVALID');
        return veto ? 1 : 0;
      } catch (cause) {this.callbackFailure ??= {cause}; return 1;}
      finally {this.callbackDepth--;}
    }, koffi.pointer(CommitHook));
    return this.replaceHook('commit', registered);
  }
  rollbackHook(callback: (() => void) | null): this {
    this.idle();
    const registered = callback === null ? undefined : koffi.register(() => {
      this.callbackDepth++;
      try {callback();}
      catch (cause) {this.callbackFailure ??= {cause};}
      finally {this.callbackDepth--;}
    }, koffi.pointer(RollbackHook));
    return this.replaceHook('rollback', registered);
  }
  updateHook(callback: ((action: UpdateAction, database: string, table: string, rowid: bigint) => void) | null): this {
    this.idle();
    const registered = callback === null ? undefined : koffi.register((_data: unknown, code: number, database: string, table: string, rowid: number | bigint) => {
      this.callbackDepth++;
      try {
        const action = code === 18 ? 'insert' : code === 23 ? 'update' : code === 9 ? 'delete' : undefined;
        if (action === undefined) throw new TypeError('SQLITE_UPDATE_HOOK_ACTION_INVALID');
        callback(action, database, table, BigInt(rowid));
      } catch (cause) {this.callbackFailure ??= {cause};}
      finally {this.callbackDepth--;}
    }, koffi.pointer(UpdateHook));
    return this.replaceHook('update', registered);
  }
  private replaceHook(kind: HookKind, registered: Callback | undefined): this {
    const install = {commit: this.api.setCommitHook, rollback: this.api.setRollbackHook, update: this.api.setUpdateHook}[kind];
    // These APIs return the previous user-data pointer, not a SQLite status.
    try {install(this.handle, registered ?? null, null);}
    catch (cause) {if (registered !== undefined) koffi.unregister(registered); throw cause;}
    const previous = this.hooks.get(kind);
    if (previous !== undefined) koffi.unregister(previous);
    if (registered === undefined) this.hooks.delete(kind);
    else this.hooks.set(kind, registered);
    return this;
  }
  interrupt(): void {if(this.open&&!this.nativeClosing&&this.backupDestination===undefined)this.api.interrupt(this.handle);}
  async observe(rules: readonly SqlObservation[] | null): Promise<void> {this.authorizer(rules === null ? null : observationAuthorizer(rules));}
  /** Shares the authorizer slot with test observations; Core never uses both at once. */
  async pluginPolicy(policy: PluginDataPolicy | null): Promise<void> {
    this.authorizer(policy === null ? null : context => authorizePluginData(policy, context));
    this.pluginHostNames = policy === null ? undefined : new Set([...policy.hostTriggers, ...policy.reads]);
    this.pluginDeniedTables = policy?.hostFtsShadows?.length ? policy.hostFtsShadows : undefined;
  }
  /** SQLite names a common table expression like a trigger or view, so a plugin
   * statement may not define one under the name of a Core object it trusts. */
  private refuseShadowingCtes(sql: string): void {
    const names = cteNames(sql), host = this.pluginHostNames;
    if (host !== undefined && (names === null || names.some(name => host.has(name)))) {
      throw new NativeSqliteError(23, 'plugin_cte_shadows_core_object');
    }
    const denied = this.pluginDeniedTables;
    if (denied !== undefined) {
      const lowerSql = sql.toLowerCase();
      for (const table of denied) {
        if (lowerSql.includes(table)) throw new NativeSqliteError(23, 'plugin_statement_mentions_host_fts_shadow');
      }
    }
  }
  backup(filename: string, destinationName = 'main', sourceName = 'main', filenameIsDestination = true): NativeBackup {
    if(destinationName!=='main'||sourceName!=='main'||typeof filenameIsDestination!=='boolean')throw new NativeSqliteError(21,'backup_options');
    // The backup peer is a physical owner of the same SQLite/WAL/SHM set.
    // Preserve the selected extent account across that boundary so destination
    // growth is reconciled by the same quota ledger after backup_step/finish.
    return new NativeBackup(this, () => NativeConnection.open(filename, {libraryPath: this.libraryPath,readonly:!filenameIsDestination,
      ...(this.extentAccount === undefined ? {} : {extentAccount: this.extentAccount})}),filenameIsDestination);
  }
  async observeExtent(): Promise<void> {
    const account=this.extentAccount;if(account===undefined||this.filename===':memory:')return;
    for(const suffix of ['', '-wal', '-shm']) {try{account.observe(this.filename+suffix,BigInt((await stat(this.filename+suffix)).size));}catch(cause){if(typeof cause==='object'&&cause!==null&&'code'in cause&&cause.code==='ENOENT')account.observe(this.filename+suffix,0n);else throw cause;}}
  }
  reserveMutation(bytes = 65536n): import('@research-assistant/data-runtime').Reservation | undefined {return this.extentAccount?.reserve(bytes,'admission');}
  close(): Promise<void> {
    if(this.callbackDepth!==0)throw new NativeSqliteError(21,'callback_reentry');
    if(this.closing!==undefined)return this.closing;
    if(this.context.getStore()?.active)return Promise.reject(new NativeSqliteError(21,'close_inside_operation'));
    this.closing=this.tail.then(async()=>{
      for(const backup of [...this.backups])await backup.physicalFinish();
      for(const statement of [...this.statements])await statement.finish();
      this.check(this.api.setAuthorizer(this.handle,null,null),'clear_authorizer');
      for (const kind of this.hooks.keys()) this.replaceHook(kind, undefined);
      this.nativeClosing=true;
      let status: number;
      try{status=await asynchronous(this.api.close,[this.handle]);}catch(cause){this.nativeClosing=false;throw cause;}
      if(status!==0){this.nativeClosing=false;this.check(status,'close');}
      this.isOpen=false;
      if(this.currentAuthorizer!==undefined)koffi.unregister(this.currentAuthorizer);this.currentAuthorizer=undefined;
      for(const callback of this.callbacks)koffi.unregister(callback);this.callbacks=[];
      this.ioVfs?.[Symbol.dispose]();
      this.check(status,'close');
    });return this.closing;
  }
  [Symbol.asyncDispose](): Promise<void> {return this.close();}
  finalized(action:()=>Promise<void>,backup=false):Promise<void>{return this.closing===undefined?this.exclusive(action,backup):this.closing;}
  beginBackupDestination():void{this.backupDestination={totalChanges:this.totalChanges,inTransaction:this.inTransaction};}
  endBackupDestination():void{this.backupDestination=undefined;}
}

export class NativeStatement {
  readonly columns: readonly {readonly name:string}[];
  readonly readonly: boolean;
  readonly parameterCount: number;
  private done=false;
  private stepFailed=false;
  private bound=false;
  private stepped=false;
  private finalizing:Promise<void>|undefined;
  constructor(private readonly owner:NativeConnection,private readonly handle:unknown, private readonly integerMode?: IntegerMode){this.columns=Array.from({length:owner.api.count(handle)},(_,index)=>({name:String(owner.api.columnName(handle,index))}));this.readonly=owner.api.readonly(handle)!==0;this.parameterCount=owner.api.parameterCount(handle);}
  private active():void{if(this.finalizing!==undefined)throw new NativeSqliteError(21,'statement_finalized');}
  bind(...args:unknown[]):Promise<this>{return this.owner.exclusive(async()=>{this.active();this.bound=false;const api=this.owner.api;api.reset(this.handle);this.owner.check(api.clearBindings(this.handle),'clear_bindings');this.done=false;this.stepFailed=false;this.stepped=false;const values=parameters(args),count:number=api.parameterCount(this.handle);
    if(Array.isArray(values)){if(values.length!==count)throw new NativeSqliteError(25,'parameter_count_mismatch');for(let i=0;i<count;i++)this.bindValue(i+1,values[i]);}
    else{for(let i=1;i<=count;i++){const key:unknown=api.parameterName(this.handle,i);if(typeof key!=='string')throw new NativeSqliteError(25,'invalid_parameter_name');const short=key.slice(1),record=values as Record<string,unknown>;if(!Object.hasOwn(record,key)&&!Object.hasOwn(record,short))throw new NativeSqliteError(25,'parameter_count_mismatch');this.bindValue(i,Object.hasOwn(record,key)?record[key]:record[short]);}}this.bound=true;return this;});}
  private bindValue(index:number,value:unknown):void{const api=this.owner.api;let code:number;
    if(value===undefined||value===null)code=api.bindNull(this.handle,index);
    else if(typeof value==='bigint')code=api.bindInteger(this.handle,index,integer(value));
    else if(typeof value==='boolean')code=api.bindInteger(this.handle,index,value?1n:0n);
    else if(typeof value==='number')code=Number.isInteger(value)&&Number.isFinite(value)&&!Object.is(value,-0)?api.bindInteger(this.handle,index,integer(BigInt(value))):api.bindReal(this.handle,index,value);
    else if(typeof value==='string'){if(!value.isWellFormed())throw new TypeError('SQLITE_TEXT_INVALID');const bytes=Buffer.from(value+'\0');code=api.bindText(this.handle,index,bytes,bytes.length-1,-1,1);}
    else if(value instanceof Uint8Array)code=value.byteLength===0?api.bindEmptyBlob(this.handle,index,0):api.bindBlob(this.handle,index,value,value.byteLength,-1);
    else if(value instanceof ArrayBuffer||value instanceof DataView){const bytes=value instanceof DataView?new Uint8Array(value.buffer,value.byteOffset,value.byteLength):new Uint8Array(value);code=bytes.length===0?api.bindEmptyBlob(this.handle,index,0):api.bindBlob(this.handle,index,bytes,bytes.length,-1);}
    else if(value instanceof Date)code=api.bindReal(this.handle,index,value.getTime());
    else if(value instanceof RegExp){this.bindValue(index,String(value));return;}
    else throw new TypeError('SQLITE_BIND_VALUE_INVALID');this.owner.check(code,'bind');
  }
  private readRow(rawTyped: true): TypedSqlRow;
  private readRow(rawTyped?: false): SqlValue[];
  private readRow(rawTyped=false): SqlValue[] | TypedSqlRow {
    const api=this.owner.api;
    const row:SqlValue[]=[], columns: {name: string; type: SqlStorageType}[] | undefined=rawTyped?[]:undefined;
    for (const [index, column] of this.columns.entries()) {
      // Observe the initial type before any API can convert a column's value.
      const storage=api.columnType(this.handle,index);
      if (columns !== undefined) {
        let type:SqlStorageType;
        switch(storage){case 1:type='Integer';break;case 2:type='Real';break;case 3:type='Text';break;case 4:type='Blob';break;case 5:type='Null';break;default:throw new NativeSqliteError(20,'invalid_column_type');}
        columns.push({name:column.name,type});
      }
      switch(storage){
        case 1:row.push(rawTyped?BigInt(api.integer(this.handle,index)):this.owner.readInteger(api.integer(this.handle,index),this.integerMode));break;
        case 2:row.push(api.real(this.handle,index));break;
        case 3:{const bytes=api.text(this.handle,index);row.push(rawTyped?copyBytes(bytes,api.bytes(this.handle,index)):readText(bytes,api.bytes(this.handle,index)));break;}
        case 4:{const bytes=api.blob(this.handle,index);row.push(copyBytes(bytes,api.bytes(this.handle,index)));break;}
        case 5:row.push(null);break;
        default:throw new NativeSqliteError(20,'invalid_column_type');
      }
    }
    return columns===undefined?row:{values:row,columns};
  }
  private next(rawTyped: true): Promise<TypedSqlRow | undefined>;
  private next(rawTyped?: false): Promise<SqlValue[] | undefined>;
  private async next(rawTyped=false): Promise<SqlValue[] | TypedSqlRow | undefined> {
    if (!await this.step()) return;
    return rawTyped ? this.readRow(true) : this.readRow(false);
  }
  getTyped():Promise<TypedSqlRow|undefined>{return this.owner.exclusive(()=>this.next(true));}
  private finishStep(code: number): boolean {
    if(code===101){this.done=true;this.owner.check(0,'step');return false;}
    if(code!==100){this.stepFailed=true;this.owner.check(code,'step');throw new NativeSqliteError(21,'step_result');}
    this.owner.check(0,'step'); return true;
  }
  private async step(): Promise<boolean> {
    this.active(); if (this.done) return false;
    this.stepped=true;
    return this.finishStep(await asynchronous(this.owner.api.step,[this.handle]));
  }
  private stepSync(): boolean {
    this.active(); if (this.done) return false;
    this.stepped=true;
    return this.finishStep(this.owner.api.step(this.handle) as number);
  }
  streamTextColumn(descriptor: number, signal?: AbortSignal | SharedArrayBuffer, maxBytes?: number): Promise<TextColumnStreamResult> {
    return this.owner.exclusive(async () => {
      this.active();
      if (!this.readonly || this.columns.length !== 1 || !this.bound || this.stepped || this.done)
        throw new NativeSqliteError(21, 'column_stream_statement');
      if (signal instanceof SharedArrayBuffer && signal.byteLength !== 4) throw new TypeError('SQLITE_COLUMN_STREAM_SIGNAL_INVALID');
      const shared = signal instanceof SharedArrayBuffer ? new Int32Array(signal) : undefined;
      const cancelled = () => shared === undefined ? signal instanceof AbortSignal && signal.aborted : Atomics.load(shared, 0) !== 0;
      // Even cancellation before the first step consumes this one-shot stream.
      this.stepped=true;
      return streamTextColumn({api: this.owner.api, handle: this.handle, next: () => this.step()}, descriptor, cancelled, maxBytes);
    });
  }
  status(counter: number, reset = false): Promise<number> {
    return this.owner.exclusive(async () => {
      this.active(); statementCounter(counter);
      if (typeof reset !== 'boolean') throw new TypeError('SQLITE_STATEMENT_RESET_INVALID');
      return statementCount(this.owner.api.statementStatus(this.handle, counter, reset ? 1 : 0));
    });
  }
  private projectRow<T>(row: SqlValue[], options?: {rowMode: 'array'}): T {
    return (options?.rowMode==='array'?row:Object.fromEntries(this.columns.map((column,index)=>[column.name,row[index]]))) as T;
  }
  get<T=Row>(options?:{rowMode:'array'}):Promise<T|undefined>{return this.owner.exclusive(async()=>{const row=await this.next();if(row===undefined)return;return this.projectRow<T>(row,options);});}
  all<T=Row>(values?: readonly unknown[], options?: {rowMode: 'array'}):Promise<T[]>{return this.owner.exclusive(async()=>{if(values!==undefined)await this.bind(values);const rows:T[]=[];if(!this.readonly){for(;;){const row=await this.next();if(row===undefined)return rows;rows.push(this.projectRow<T>(row,options));}}const SYNC_BATCH_ROWS=64,SYNC_SLICE_MS=4;for(;;){const t0=performance.now();if(!await this.step())return rows;rows.push(this.projectRow<T>(this.readRow(false),options));if(performance.now()-t0>=2)continue;const sliceStart=performance.now();for(let i=1;i<SYNC_BATCH_ROWS;i++){if(!this.stepSync())return rows;rows.push(this.projectRow<T>(this.readRow(false),options));if(performance.now()-sliceStart>=SYNC_SLICE_MS)break;}}});}
  allArrays(values?: readonly unknown[]): Promise<unknown[][]> {return this.all<unknown[]>(values, {rowMode: 'array'});}
  run(...values: unknown[]):Promise<RunResult>{return this.runWithAdmission(values,true);}
  /** Internal owner path avoids reserving the same direct run twice. */
  runWithAdmission(values: readonly unknown[], admit: boolean): Promise<RunResult>{return this.owner.exclusive(async()=>{const reservation=admit?this.owner.reserveMutation():undefined;try{if(values.length)await this.bind(...values);while(await this.next()!==undefined){}await this.owner.observeExtent();const changes=Number(this.owner.api.changes(this.owner.handle));if(!Number.isSafeInteger(changes)||changes<0)throw new RangeError('SQLITE_CHANGES_PRECISION_LOSS');return{lastID:this.owner.readInteger(this.owner.api.lastId(this.owner.handle)),changes};}finally{reservation?.close();}});}
  async *iterate(...values: unknown[]): AsyncIterableIterator<Row> {
    try {await this.bind(...values); for (;;) {const row = await this.get(); if (row === undefined) return; yield row;}}
    finally {await this.reset();}
  }
  reset():Promise<this>{return this.owner.exclusive(async()=>{this.active();this.owner.check(this.owner.api.reset(this.handle),'reset');this.done=false;this.stepFailed=false;this.bound=false;this.stepped=false;return this;});}
  finish():Promise<void>{return this.finalizing??=this.physicalFinalize();}
  private async physicalFinalize():Promise<void>{const code=await asynchronous(this.owner.api.finalize,[this.handle]);this.owner.statements.delete(this);if(!this.stepFailed)this.owner.check(code,'finalize');}
  finalize():Promise<void>{return this.finalizing??this.owner.finalized(()=>this.finish());}
  [Symbol.asyncDispose]():Promise<void>{return this.finalize();}
}
