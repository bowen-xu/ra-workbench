/** Physical thread/notify/channel/SQL-callback binding only. Every dispatched Core action is in actual test closures. */
import type {Connection} from '../../../../src/storage/connection.mts';
export interface Sender<T> {send(value: T): void;}
export interface Receiver<T> {recvTimeout(timeoutMs: number): T; recv(): T;}
export interface Notify {notifyOne(): void; notified(signal?: AbortSignal): Promise<void>;}
export interface Task<T> {abort(): void; join(): Promise<T>;}
export type AuthAction = {kind: 'read'; tableName: string; columnName: string} | {kind: 'transaction'; operation: 'begin' | 'commit' | 'rollback'} | {kind: 'other'};
export interface Concurrency {
  channel<T>(): readonly [Sender<T>, Receiver<T>]; notify(): Notify;
  spawn<T>(action: () => Promise<T>): Task<T>; spawnBlocking<T>(action: () => T | Promise<T>): Task<T>;
  timeout<T>(timeoutMs: number, promise: Promise<T>): Promise<T>;
  isElapsed(cause: unknown): boolean; isCancelled(cause: unknown): boolean; yieldNow(): Promise<void>;
  authorizer(connection: Connection, callback: (action: AuthAction) => 'allow' | 'deny'): void;
  scalarFunction(connection: Connection, name: string, arity: number, callback: () => bigint): void;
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
