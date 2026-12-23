import {utilityProcess, type UtilityProcess} from 'electron';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {decodeCommandReply, type CommandReply} from '../../../../services/core/src/app/command-protocol.mjs';
import {decodeHostOperation, decodeFailure, failure, headerPairs, headers, identifier, record,
  type AssetValue, type DesktopInitialization, type HostOperation} from '../../../../services/core/src/app/electron-protocol.mjs';

interface Pending {readonly resolveOnExit: boolean; resolve(value: unknown): void; reject(cause: unknown): void}
export interface CoreReady {readonly processId: number; readonly commandNames: readonly string[]}
export interface ElectronCoreHost {
  execute(operation: HostOperation): unknown | Promise<unknown>;
  event(name: string, bytes: Uint8Array): void;
  report(message: string): void;
}
function portError(value: unknown): Error {
  const error = decodeFailure(value); return Object.assign(new Error(error.message), {code: error.code});
}
function requestError(cause: unknown, requestId: string): Error {
  const detail = failure(cause);
  return Object.assign(new Error(detail.message, {cause}), {code: detail.code, requestId});
}

/** Owns a real Core utility process. Normal shutdown has no force-kill timeout:
 * original Core shutdown may fail and must leave the application alive. */
export class ElectronCoreProcess {
  private readonly child: UtilityProcess;
  private readonly readiness = Promise.withResolvers<CoreReady>();
  private readonly exit = Promise.withResolvers<number>();
  private readonly pending = new Map<string, Pending>();
  private finalizing: Promise<number> | undefined;
  private quitFence: PromiseWithResolvers<'aborted' | 'stopped'> | undefined;
  private cleanlyStopped = false;
  private readyState: 'starting' | 'ready' | 'failed' = 'starting';
  private stopped = false;
  private joined = false;
  readonly ready = this.readiness.promise;
  readonly exited = this.exit.promise;
  isReady(): boolean {return this.readyState === 'ready' && !this.joined;}
  /** Non-undefined while a confirmed quit is in flight or after Core has cleanly exited. */
  activeQuit(): Promise<'aborted' | 'stopped'> | undefined {
    if (this.cleanlyStopped) return Promise.resolve('stopped');
    return this.quitFence?.promise;
  }
  private beginQuitFence(): PromiseWithResolvers<'aborted' | 'stopped'> {
    return this.quitFence ??= Promise.withResolvers<'aborted' | 'stopped'>();
  }
  private abortQuitFence(fence: PromiseWithResolvers<'aborted' | 'stopped'>): void {
    if (this.quitFence === fence && !this.cleanlyStopped) {
      this.quitFence = undefined;
      fence.resolve('aborted');
    }
  }

  constructor(entry: string, options: DesktopInitialization, private readonly host: ElectronCoreHost) {
    const compileCacheDirectory = path.join(options.paths.cache, 'v8-compile-cache');
    this.child = utilityProcess.fork(entry, [], {
      serviceName: 'Research Assistant Core',
      execArgv: ['--no-experimental-strip-types'],
      env: {...process.env, NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? compileCacheDirectory},
    });
    this.child.on('message', (value: unknown) => {
      void this.receive(value).catch(cause => this.fail(cause));
    });
    this.child.once('exit', code => {
      this.joined = true;
      if (this.readyState === 'starting') this.readyState = 'failed';
      const cause = new Error(`CORE_PROCESS_EXITED: ${code}`);
      this.readiness.reject(cause);
      const cleanStop = code === 0 && this.stopped;
      if (cleanStop) this.cleanlyStopped = true;
      const fence = this.quitFence;
      this.quitFence = undefined;
      fence?.resolve(cleanStop ? 'stopped' : 'aborted');
      for (const [id, request] of this.pending) {
        if (request.resolveOnExit && cleanStop) request.resolve(code);
        else if (!cleanStop) request.reject(requestError(cause, id));
      }
      this.pending.clear();
      this.exit.resolve(code);
    });
    this.child.postMessage({kind: 'initialize', options});
  }
  private fail(cause: unknown): void {
    if (this.readyState === 'starting') this.readyState = 'failed';
    this.readiness.reject(cause);
    for (const [id, request] of this.pending) request.reject(requestError(cause, id));
    this.pending.clear();
    this.host.report(cause instanceof Error ? cause.message : 'CORE_PORT_FAILED');
  }
  private async receive(value: unknown): Promise<void> {
    if (!record(value)) throw new Error('CORE_PORT_MESSAGE_INVALID');
    switch (value.kind) {
      case 'host': {
        if (!identifier(value.id)) break;
        try {
          const result = await this.host.execute(decodeHostOperation(value.operation));
          this.child.postMessage({kind: 'host-result', id: value.id, ok: true, value: result});
        } catch (cause) {this.child.postMessage({kind: 'host-result', id: value.id, ok: false, error: failure(cause)});}
        return;
      }
      case 'ready': {
        if (typeof value.processId !== 'number' || !Number.isSafeInteger(value.processId) || value.processId < 1
          || !Array.isArray(value.commandNames) || !value.commandNames.every(name => typeof name === 'string')) break;
        const names = value.commandNames as string[];
        if (new Set(names).size !== names.length) throw new Error('CORE_COMMAND_BINDINGS_DUPLICATED');
        this.readyState = 'ready';
        this.readiness.resolve({processId: value.processId, commandNames: names}); return;
      }
      case 'event': if (typeof value.name !== 'string' || !(value.bytes instanceof Uint8Array)) break; this.host.event(value.name, value.bytes); return;
      case 'report': if (typeof value.message !== 'string') break; this.host.report(value.message); return;
      case 'pong': {
        if (!identifier(value.id) || typeof value.processId !== 'number') break;
        this.settle(value.id, value.processId); return;
      }
      case 'webview-opened': {
        if (!identifier(value.id)) break;
        this.settle(value.id, undefined); return;
      }
      case 'command-result': {
        if (!identifier(value.id)) break;
        this.settle(value.id, value.reply); return;
      }
      case 'resource-result': {
        if (!identifier(value.id) || typeof value.status !== 'number' || !(value.bytes instanceof Uint8Array)) break;
        const pairs = headers(value.headers);
        this.settle(value.id, new Response(new Uint8Array(value.bytes), {status: value.status, headers: pairs as [string, string][]})); return;
      }
      case 'quit-failed': case 'request-failed': {
        if (!identifier(value.id)) break;
        this.settle(value.id, undefined, Object.assign(portError(value.error), {requestId: value.id})); return;
      }
      case 'stopped': this.stopped = true; return;
      case 'startup-failed': case 'port-failed': throw portError(value.error);
    }
    throw new Error('CORE_PORT_MESSAGE_INVALID');
  }
  private settle(id: string, value: unknown, error?: Error): void {
    const pending = this.pending.get(id); if (pending === undefined) return;
    this.pending.delete(id);
    if (error === undefined) pending.resolve(value); else pending.reject(error);
  }
  private request<T>(message: Record<string, unknown>, decode: (value: unknown, requestId: string) => T, resolveOnExit = false): Promise<T> {
    if (this.joined) return Promise.reject(new Error('CORE_PROCESS_EXITED'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve(value) {try {resolve(decode(value, id));} catch (cause) {reject(requestError(cause, id));}}, reject, resolveOnExit});
      try {this.child.postMessage({...message, id});} catch (cause) {this.pending.delete(id); reject(requestError(cause, id));}
    });
  }
  async ping(): Promise<number> {await this.ready; return this.request({kind: 'ping'}, result => {if (typeof result !== 'number') throw new Error('CORE_PING_INVALID'); return result;});}
  /** IDs are generated by main for its authorized frame lifetime, never taken
   * from a renderer's command arguments. A replacement document gets a new ID. */
  async openWebview(): Promise<string> {
    await this.ready; const webviewId = randomUUID();
    await this.request({kind: 'webview-open', webviewId}, value => {if (value !== undefined) throw new Error('CORE_WEBVIEW_REPLY_INVALID');});
    return webviewId;
  }
  closeWebview(webviewId: string): void {if (!this.joined) this.child.postMessage({kind: 'webview-close', webviewId});}
  async invoke(webviewId: string, command: string, bytes: Uint8Array): Promise<CommandReply> {
    await this.ready;
    const fence = command === 'confirm_app_quit' ? this.beginQuitFence() : undefined;
    try {
      const reply = await this.request({kind: 'command-invoke', webviewId, command, bytes: new Uint8Array(bytes)},
        (value, requestId) => decodeCommandReply(value, requestId, command));
      if (command === 'confirm_app_quit') {
        if (!reply.ok) {
          if (fence !== undefined) this.abortQuitFence(fence);
          return reply;
        }
        const code = await this.exited;
        if (code !== 0 || !this.stopped) throw requestError(new Error(`CORE_SHUTDOWN_INCOMPLETE: ${code}`), reply.requestId);
      }
      return reply;
    } catch (cause) {
      if (fence !== undefined) this.abortQuitFence(fence);
      throw cause;
    }
  }
  async resource(request: Request): Promise<Response> {
    await this.ready;
    return this.request({kind: 'resource', url: request.url, method: request.method, headers: headerPairs(request.headers)},
      result => {if (!(result instanceof Response)) throw new Error('CORE_RESOURCE_REPLY_INVALID'); return result;});
  }
  async requestQuit(): Promise<void> {
    if (!this.isReady()) return;
    this.child.postMessage({kind: 'exit-requested'});
  }
  async reopen(hasVisibleWindows: boolean): Promise<void> {await this.ready; this.child.postMessage({kind: 'reopen', hasVisibleWindows});}
  windowDestroyed(): void {if (!this.joined) this.child.postMessage({kind: 'window-destroyed'});}
  sendUpdateProgress(token: string, chunkLength: number, totalBytes: number | null): void {
    if (!this.joined) this.child.postMessage({kind: 'update-progress', token, chunkLength, totalBytes});
  }
  confirmQuit(): Promise<number> {
    if (this.finalizing !== undefined) return this.finalizing;
    const fence = this.beginQuitFence();
    const operation = async () => {
      await this.ready;
      // A successful quit ends the process, not a synthetic acknowledgement.
      const code = await this.request({kind: 'confirm-quit'}, value => value, true);
      if (code !== 0 || !this.stopped) throw new Error(`CORE_SHUTDOWN_INCOMPLETE: ${code}`);
      return code;
    };
    const result = operation(); this.finalizing = result;
    void result.catch(() => {
      if (this.finalizing === result && !this.joined) this.finalizing = undefined;
      this.abortQuitFence(fence);
    });
    return result;
  }
}
