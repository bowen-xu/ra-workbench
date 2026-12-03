/** Node async equivalents of original task/notify/channel controls. Core owns physical I/O. */
import type {Connection} from '../../../../src/storage/connection.mts';
export interface Sender<T> {send(value: T): void;}
export interface Receiver<T> {recvTimeout(timeoutMs: number,signal?:AbortSignal): Promise<T>; recv(signal?:AbortSignal): Promise<T>;}
export interface Notify {notifyOne(): void; notified(signal?: AbortSignal): Promise<void>;}
export interface Task<T> {abort(): void; join(signal?:AbortSignal): Promise<T>;isFinished():boolean;}
export type AuthAction = {kind: 'read'; tableName: string; columnName: string} | {kind:'insert';tableName:string} | {kind: 'transaction'; operation: 'begin' | 'commit' | 'rollback'} | {kind: 'other'};
export interface Concurrency {
  channel<T>(): readonly [Sender<T>, Receiver<T>]; notify(): Notify;
  spawn<T>(action: (signal:AbortSignal) => Promise<T>): Task<T>; spawnBlocking<T>(action: (signal:AbortSignal) => T | Promise<T>): Task<T>;
  timeout<T>(timeoutMs: number, promise: Promise<T>): Promise<T>;
  isElapsed(cause: unknown): boolean; isCancelled(cause: unknown): boolean;isPanic(cause:unknown):boolean;panic(message:string):never; yieldNow(signal?:AbortSignal): Promise<void>;
  authorizer(connection: Connection, callback: (action: AuthAction) => 'allow' | 'deny' | Promise<'allow'|'deny'>): void;
  scalarFunction(connection: Connection, name: string, arity: number, callback: (...arguments_:unknown[]) => bigint|Promise<bigint>): void;
}
export class AtomicCounter {
  private readonly data = new BigInt64Array(new SharedArrayBuffer(8));
  load(): bigint {return Atomics.load(this.data, 0);}
  fetchAdd(value: bigint): bigint {return Atomics.add(this.data, 0, value);}
}
export class AtomicFlag {
  private readonly data = new Int32Array(new SharedArrayBuffer(4));
  swap(value: boolean): boolean {return Atomics.exchange(this.data, 0, value ? 1 : 0) !== 0;}
}
