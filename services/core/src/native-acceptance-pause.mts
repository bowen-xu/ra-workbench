// Original core/native_acceptance_pause.rs. Included only for debug + development-data + Unix builds (src/lib.rs guard).
import {chmod, lstat, stat, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer, type Server, type Socket} from 'node:net';
import {createHash} from 'node:crypto';
import {ModelError} from '@research-assistant/agent-core/model';
import {requireDevelopmentBuild} from './app/development-build.mts';
export type EndpointName = 'ModelResponse';
export const EndpointName = {ModelResponse: 'ModelResponse'} as const;
export function fileName(name: EndpointName): string {switch (name) {case 'ModelResponse': return 'model-release.sock';}}
export function endpointPath(root: string, name: EndpointName): string {
  if (process.platform !== 'win32') return join(root, fileName(name));
  return `\\\\.\\pipe\\research-assistant-${createHash('sha256').update(root + '\0' + name).digest('hex').slice(0, 32)}`;
}
function requireAcceptanceBuild(): void {requireDevelopmentBuild();}
/** Original Endpoint Drop. Ownership begins only after a successful bind; existing paths are never removed. */
class Endpoint implements AsyncDisposable {
  owned = false;
  constructor(readonly path: string) {}
  async [Symbol.asyncDispose](): Promise<void> {if (!this.owned) return; this.owned = false; try {await unlink(this.path);} catch { /* Original remove_file in Drop ignores failure, including Node server.close's prior unlink. */ }}
}
interface Acceptor {resolve(socket: Socket): void; reject(cause: unknown): void;}
/** One-shot local release point. Its listener, accepted streams and tiny endpoint drain before the operation releases ownership. */
export class Gate implements AsyncDisposable {
  private readonly connections = new Set<Socket>(); private readonly pending: Socket[] = [];
  private acceptor: Acceptor | null = null; private failure: ModelError | null = null; private consumed = false;
  private cleanup: Promise<void> | null = null;
  private constructor(private readonly listener: Server, private readonly endpoint: Endpoint) {
    listener.on('connection', socket => {
      this.connections.add(socket);
      // A paused accepted stream can fail before wait starts; the reader still reports InvalidRequest for failed byte input.
      socket.on('error', () => { /* The original read_u8 outcome is consumed in readByte; no raw socket cause is published. */ });
      socket.once('close', () => {this.connections.delete(socket);});
      if (this.cleanup !== null) {socket.destroy(); return;}
      if (this.acceptor !== null) {const acceptor = this.acceptor; this.acceptor = null; acceptor.resolve(socket);} else this.pending.push(socket);
    });
    listener.on('error', () => {this.failure = new ModelError('Unavailable'); const acceptor = this.acceptor; this.acceptor = null; acceptor?.reject(this.failure);});
  }
  static async bind(root: string, name: EndpointName, signal?: AbortSignal): Promise<Gate> {
    requireAcceptanceBuild(); signal?.throwIfAborted();
    // The caller has validated the exact synthetic root and scope. Preserve the original private-root mask check.
    let mode: number; try {mode = (await stat(root)).mode;} catch {throw new ModelError('InvalidRequest');}
    if (process.platform !== 'win32' && (mode & 0o077) !== 0) throw new ModelError('InvalidRequest');
    const path = endpointPath(root, name);
    if (process.platform !== 'win32') {
      try {await lstat(path); throw new ModelError('InvalidRequest');} catch (cause) {if (!(typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT')) throw new ModelError('InvalidRequest');}
    }
    signal?.throwIfAborted(); const listener = createServer({pauseOnConnect: true}), endpoint = new Endpoint(path), gate = new Gate(listener, endpoint);
    try {
      try {await new Promise<void>((resolve, reject) => {
        const failed = () => {listener.off('listening', ready); reject(new ModelError('InvalidRequest'));};
        const ready = () => {listener.off('error', failed); resolve();};
        listener.once('error', failed); listener.once('listening', ready); listener.listen(path);
      });} catch {throw new ModelError('InvalidRequest');}
      endpoint.owned = true;
      // Node's listener is nonblocking. The original Unix permission operation still precedes returning a usable Gate.
      if (process.platform !== 'win32') {try {await chmod(path, 0o600);} catch {throw new ModelError('Unavailable');}}
      signal?.throwIfAborted(); return gate;
    } catch (cause) {await gate[Symbol.asyncDispose](); throw cause;}
  }
  async wait(limitMs: number, signal?: AbortSignal): Promise<void> {
    requireAcceptanceBuild(); if (this.consumed) throw new ModelError('Unavailable'); this.consumed = true;
    const timeout = new AbortController(), timer = setTimeout(() => timeout.abort(new ModelError('Unavailable')), limitMs), cancellation = signal === undefined ? timeout.signal : AbortSignal.any([signal, timeout.signal]);
    let connection: Socket | null = null;
    try {connection = await this.accept(cancellation); const byte = await readByte(connection, cancellation); if (byte !== 1) throw new ModelError('InvalidRequest');}
    finally {clearTimeout(timer); connection?.destroy(); await this[Symbol.asyncDispose]();}
  }
  private accept(signal: AbortSignal): Promise<Socket> {
    if (signal.aborted) return Promise.reject(signal.reason); if (this.failure !== null) return Promise.reject(this.failure); if (this.cleanup !== null) return Promise.reject(new ModelError('Unavailable'));
    const existing = this.pending.shift(); if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const finish = (cause: unknown, socket?: Socket) => {signal.removeEventListener('abort', cancel); if (this.acceptor === acceptor) this.acceptor = null; if (socket === undefined) reject(cause); else resolve(socket);};
      const cancel = () => {finish(signal.reason);};
      const acceptor: Acceptor = {resolve: socket => {finish(null, socket);}, reject: cause => {finish(cause);}};
      this.acceptor = acceptor; signal.addEventListener('abort', cancel, {once: true}); if (signal.aborted) cancel();
    });
  }
  [Symbol.asyncDispose](): Promise<void> {
    if (this.cleanup !== null) return this.cleanup;
    this.cleanup = this.close(); return this.cleanup;
  }
  private async close(): Promise<void> {
    const acceptor = this.acceptor; this.acceptor = null; acceptor?.reject(new ModelError('Unavailable'));
    // Initiate listener closure, destroy every accepted stream, then await both close paths before unlinking.
    const listenerClosed = new Promise<void>(resolve => {try {this.listener.close(() => {resolve();});} catch {resolve();}}), streams = [...this.connections].map(socket => new Promise<void>(resolve => {if (socket.closed) {resolve(); return;} socket.once('close', () => {resolve();}); socket.destroy();}));
    await Promise.all([listenerClosed, ...streams]); this.pending.length = 0; await this.endpoint[Symbol.asyncDispose]();
  }
}
function readByte(connection: Socket, signal: AbortSignal): Promise<number> {
  if (signal.aborted) return Promise.reject(signal.reason); if (connection.destroyed) return Promise.reject(new ModelError('InvalidRequest'));
  return new Promise((resolve, reject) => {
    let complete = false;
    const finish = (cause: unknown, byte?: number) => {if (complete) return; complete = true; connection.off('data', data); connection.off('end', ended); connection.off('close', ended); connection.off('error', failed); signal.removeEventListener('abort', cancel); connection.pause(); if (byte === undefined) reject(cause); else resolve(byte);};
    const data = (chunk: Buffer) => {if (chunk.length !== 0) finish(null, chunk[0]!);};
    const ended = () => {finish(new ModelError('InvalidRequest'));}; const failed = () => {finish(new ModelError('InvalidRequest'));}; const cancel = () => {finish(signal.reason);};
    connection.on('data', data); connection.once('end', ended); connection.once('close', ended); connection.once('error', failed); signal.addEventListener('abort', cancel, {once: true}); if (signal.aborted) cancel(); else connection.resume();
  });
}
