import {parentPort, workerData, MessagePort, receiveMessageOnPort} from 'node:worker_threads';
import {NativeConnection, type NativeStatement, type OpenOptions} from './connection.mts';
import type {NativeBackup} from './backup.mts';
import {record, number, mode, command, failure, RemoteScalarError, type Command} from './worker-protocol.mts';
import {workerCopy, workerWireCopy} from './worker-copy.mts';
import {sqlErrorMessages} from '../sql-error-messages.mts';

const input: unknown = workerData;
if (parentPort === null || !record(input) || typeof input.filename !== 'string' || !record(input.options) || typeof input.options.libraryPath !== 'string' || !(input.replies instanceof MessagePort)) throw new Error('SQLITE_WORKER_INPUT_INVALID');
const port = parentPort, replies = input.replies;
const options: OpenOptions = {libraryPath: input.options.libraryPath, integerMode: mode(input.options.integerMode), readonly: input.options.readonly === true, errorMessages: sqlErrorMessages(input.options.errorMessages ?? [])};
if (input.options.ioCounters !== undefined) {
  if (!(input.options.ioCounters instanceof SharedArrayBuffer) || input.options.ioCounters.byteLength !== 40) throw new Error('SQLITE_WORKER_IO_COUNTERS_INVALID');
  Object.assign(options, {ioCounters: input.options.ioCounters});
}
const db = await NativeConnection.open(input.filename, options);
const statements = new Map<number, NativeStatement>(), backups = new Map<number, NativeBackup>();
let nextToken = 0, nextCall = 0, currentJob: number | undefined, tail: Promise<void> = Promise.resolve(), totalChanges: number | bigint = 0;

function scalar(key: number, args: readonly unknown[], timeoutMs=30000): unknown {
  const call = nextCall++, signal = new Int32Array(new SharedArrayBuffer(4));
  port.postMessage({kind: 'scalar', job: currentJob, call, key, args: workerWireCopy(args), signal: signal.buffer});
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const response: unknown = receiveMessageOnPort(replies)?.message;
    if (record(response) && response.call === call) {
      if (response.ok === true) return response.value;
      throw new RemoteScalarError(call);
    }
    // An expired reply is never consumed as the result of another invocation.
    if (response !== undefined) continue;
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('SQLITE_WORKER_SCALAR_TIMEOUT');
    Atomics.wait(signal, 0, 0, remaining);
  }
}
function statement(token: number): NativeStatement {
  const value = statements.get(token); if (value === undefined) throw new Error('SQLITE_WORKER_STATEMENT_MISSING'); return value;
}
function backup(token: number): NativeBackup {
  const value = backups.get(token); if (value === undefined) throw new Error('SQLITE_WORKER_BACKUP_MISSING'); return value;
}
async function execute(request: Command): Promise<unknown> {
  switch (request.op) {
    case 'streamTextColumn': return statement(request.token).streamTextColumn(request.descriptor, request.signal, request.maxBytes);
    case 'exec': await db.exec(request.sql); return;
    case 'get': return db.get(request.sql, ...request.values);
    case 'all': return db.all(request.sql, ...request.values);
    case 'run': return db.run(request.sql, ...request.values);
    case 'prepare': {
      const value = await db.prepare(request.sql, request.integerMode === undefined ? undefined : {integerMode: request.integerMode}), token = nextToken++;
      statements.set(token, value); return {token, columns: value.columns, readonly: value.readonly, parameterCount: value.parameterCount};
    }
    case 'statement': {
      const value = statement(request.token);
      switch (request.action) {
        case 'bind': await value.bind(...request.values); return;
        case 'getTyped': return value.getTyped();
        case 'get': return value.get(request.array ? {rowMode: 'array'} : undefined);
        case 'all': if (request.values.length) await value.bind(...request.values); return value.all(undefined, request.array ? {rowMode: 'array'} : undefined);
        case 'run': return value.run(...request.values);
        case 'reset': await value.reset(); return;
        case 'finalize': await value.finalize(); statements.delete(request.token); return;
      }
    }
    case 'statementStatus': return statement(request.token).status(request.counter, request.reset);
    case 'configure':
      if (request.option === 'integerMode') db.configure(request.option, request.value);
      else db.configure(request.option, request.value);
      return;
    case 'function': db.registerFunction(request.name, request.options, request.arity, (...args: unknown[]) => scalar(request.key, args,request.callbackTimeoutMs)); return;
    case 'authorizer': {
      const key=request.key;
      db.authorizer(key===null?null:context=>{
        const decision=scalar(key,[context],request.callbackTimeoutMs);
        if(decision!=='allow'&&decision!=='deny'&&decision!=='ignore')throw new TypeError('SQLITE_AUTHORIZATION_INVALID');
        return decision;
      });
      return;
    }
    case 'observe': await db.observe(request.rules); return;
    case 'pluginPolicy': await db.pluginPolicy(request.policy); return;
    case 'hook': {
      const key = request.key;
      if (request.hook === 'commit') db.commitHook(key === null ? null : () => {
        const veto = scalar(key, [], request.callbackTimeoutMs);
        if (typeof veto !== 'boolean') throw new TypeError('SQLITE_COMMIT_HOOK_RESULT_INVALID');
        return veto;
      });
      else if (request.hook === 'rollback') db.rollbackHook(key === null ? null : () => {scalar(key, [], request.callbackTimeoutMs);});
      else db.updateHook(key === null ? null : (...args) => {scalar(key, args, request.callbackTimeoutMs);});
      return;
    }
    case 'errorMessages': await db.declareErrorMessages(request.messages); return;
    case 'backup': {
      const value = db.backup(request.filename,'main','main',request.filenameIsDestination), token = nextToken++;
      backups.set(token, value); return token;
    }
    case 'backupStep': return backup(request.token).step(request.pages);
    case 'backupFinish': try{await backup(request.token).finish();}finally{backups.delete(request.token);}return;
    case 'close': await db.close(); return;
  }
}
port.on('message', (message: unknown) => {
  if (!record(message)) return;
  if (message.kind === 'interrupt') {db.interrupt(); return;}
  const id = number(message.id);
  tail = tail.then(async () => {
    currentJob = id;
    try {
      const request = command(message.command), value = await execute(request);
      if (db.open) totalChanges = db.totalChanges;
      port.postMessage({kind: 'result', id, ok: true, value: workerWireCopy(value), open: db.open, inTransaction: db.open ? db.inTransaction : false, totalChanges});
      if (request.op === 'close') {replies.close(); port.close();}
    } catch (cause) {
      if (db.open) totalChanges = db.totalChanges;
      port.postMessage({kind: 'result', id, ok: false, error: failure(cause), open: db.open, inTransaction: db.open ? db.inTransaction : false, totalChanges});
    } finally {currentJob = undefined;}
  });
});
port.postMessage({kind: 'ready'});
