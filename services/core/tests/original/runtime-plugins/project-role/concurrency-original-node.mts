/** Node equivalents of the original task/channel controls. Core retains actual
 * SQL/host/process work. Cancellation is cooperative; no JS closure is copied to a thread. */
import {setImmediate} from 'node:timers/promises';
import {Notify} from '../../agent/cancellation-source-child-original/notify.mts';
import {deadline, NativeWaitTimeout, waitOwned} from '../../../../src/runtime-plugins/native/owned-task.mts';
import {WorkerConnection} from '../../../../src/storage/native-sqlite/worker-connection.mts';
import type {AuthorizerContext} from '../../../../src/storage/native-sqlite/types.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {AuthAction, Concurrency, Receiver, Sender, Task} from './concurrency-original-contract.mts';

export class TaskCancelled extends Error {
  constructor() {super('original task waiter canceled');}
}
export class TaskPanic extends Error {}

class NodeTask<T> implements Task<T> {
  private readonly controller = new AbortController();
  private finished = false;
  private readonly completion: Promise<T>;
  constructor(action: (signal: AbortSignal) => T | Promise<T>) {
    this.completion = Promise.resolve().then(() => {
      this.controller.signal.throwIfAborted();
      return action(this.controller.signal);
    });
    // Retain and observe actual completion even after join's observer leaves.
    this.completion.then(() => {this.finished = true;}, () => {this.finished = true;});
  }
  abort(): void {this.controller.abort(new TaskCancelled());}
  isFinished(): boolean {return this.finished;}
  join(signal?: AbortSignal): Promise<T> {
    return waitOwned(this.completion, signal === undefined ? this.controller.signal
      : AbortSignal.any([signal, this.controller.signal]));
  }
}

function channel<T>(): readonly [Sender<T>, Receiver<T>] {
  const values: {value: T}[] = [];
  const waiting: Array<{resolve(value: T): void; dispose(): void}> = [];
  const receive = (signal?: AbortSignal): Promise<T> => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const queued = values.shift();
    if (queued !== undefined) return Promise.resolve(queued.value);
    return new Promise<T>((resolve, reject) => {
      const waiter = {resolve, dispose: () => signal?.removeEventListener('abort', abort)};
      const abort = () => {
        const index = waiting.indexOf(waiter);
        if (index !== -1) waiting.splice(index, 1);
        waiter.dispose(); reject(signal?.reason);
      };
      waiting.push(waiter); signal?.addEventListener('abort', abort, {once: true});
    });
  };
  return [{send(value) {
    const waiter = waiting.shift();
    if (waiter) {waiter.dispose(); waiter.resolve(value);} else values.push({value});
  }}, {recv: receive, recvTimeout: (ms, signal) => deadline(ms, inner => receive(inner), signal)}];
}

export function sqlWorker(connection: Connection): WorkerConnection {
  if (!(connection instanceof WorkerConnection)) throw new Error('SQLITE_WORKER_CALLBACK_REQUIRED');
  return connection;
}
function action(context: AuthorizerContext): AuthAction {
  if (context.code === 20) return {kind: 'read', tableName: context.argument1 ?? '', columnName: context.argument2 ?? ''};
  if (context.code === 18) return {kind: 'insert', tableName: context.argument1 ?? ''};
  if (context.code === 22) {
    const operation = context.argument1?.toLowerCase();
    if (operation === 'begin' || operation === 'commit' || operation === 'rollback') return {kind: 'transaction', operation};
  }
  return {kind: 'other'};
}

export function createConcurrency(): Concurrency {
  return {
    channel, notify: () => new Notify(),
    spawn: operation => new NodeTask(operation), spawnBlocking: operation => new NodeTask(operation),
    // A Promise-only timeout ends observation. Physical owners settle their accepted work.
    timeout: (ms, pending) => deadline(ms, signal => waitOwned(pending, signal)),
    isElapsed: cause => cause instanceof NativeWaitTimeout,
    isCancelled: cause => cause instanceof TaskCancelled, isPanic: cause => cause instanceof TaskPanic,
    panic(message): never {throw new TaskPanic(message);},
    yieldNow: async signal => {await setImmediate(undefined, {signal});},
    authorizer(connection, callback) {
      sqlWorker(connection).authorizer(context => callback(action(context)), 120000);
    },
    scalarFunction(connection, name, arity, callback) {
      sqlWorker(connection).asyncFunction(name, {directOnly: false}, arity, callback, 120000);
    },
  };
}
export const runtime = createConcurrency();
export const concurrency = runtime;
