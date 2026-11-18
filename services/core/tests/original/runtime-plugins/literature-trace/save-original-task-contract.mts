/** Original Tokio task/mpsc physical test binding contract. The Node worker binding is not implemented here.
 * Actual save/SQL/UDF closures remain in save-original.test.mts, never a string action dispatcher.
 * A synchronous receiver must run on the owned SQL/worker thread, never the application event loop. */
export interface SourceTask<T> {readonly promise: Promise<T>; abort(): void;}
export interface Sender<T> {send(value: T): void;}
export interface Receiver<T> {recv(): T; recvTimeout(milliseconds: number): T;}
export interface SaveTaskPlatform {
  spawn<T>(action: () => Promise<T>): SourceTask<T>;
  spawnBlocking<T>(action: () => Promise<T> | T): SourceTask<T>;
  channel<T>(): readonly [Sender<T>, Receiver<T>];
  isCancelled(cause: unknown): boolean;
}
