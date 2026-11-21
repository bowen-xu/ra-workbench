/** Original task/mpsc shape with explicit asynchronous Node waits. Physical SQL
 * remains in the real worker; arbitrary JS closures never block the app loop. */
export interface SourceTask<T> {readonly promise: Promise<T>; readonly settled: Promise<PromiseSettledResult<T>>; abort(): void;}
export interface Sender<T> {send(value: T): void;}
export interface Receiver<T> {recv(): Promise<T>; recvTimeout(milliseconds: number): Promise<T>;}
export interface SaveTaskPlatform {
  spawn<T>(action: () => Promise<T>): SourceTask<T>;
  spawnBlocking<T>(action: () => Promise<T> | T): SourceTask<T>;
  channel<T>(): readonly [Sender<T>, Receiver<T>];
  isCancelled(cause: unknown): boolean;
}
