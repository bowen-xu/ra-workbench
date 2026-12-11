// Original core/ai/codex_app_server.rs, Workbench c54f796. Authentication-only bundled process.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { AsyncMutex as CoreMutex } from '../storage/synchronization.mts';
import { waitOwned } from '../runtime-plugins/native/owned-task.mts';
import { WatchValue } from '../runtime/watch-value.mts';
import { mkdir, chmod, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { AppHandle } from '../runtime/app-handle.mts';
import type { ChatGptAccountStatus, ChatGptLoginStart } from './model.mts';
import { AiError } from './error.mts';
import { PendingRequest, type Pending } from './codex-app-server/pending-request.mts';
import { spawnReader, failPending } from './codex-app-server/process-reader.mts';

export const REQUEST_TIMEOUT = 30000;

export class AsyncMutex {
  private readonly owner = new CoreMutex(undefined);
  async lock(signal?: AbortSignal): Promise<AsyncDisposable> {
    const lease = await this.owner.acquire(signal);
    return { [Symbol.asyncDispose]: async () => {
        lease.release();
      } };
  }
}
export { WatchValue } from '../runtime/watch-value.mts';

export class Broadcast<T> {
  private listeners = new Set<{
    queue: T[];
    wake: (() => void) | null;
    lagged: boolean;
  }>();
  constructor(private readonly capacity: number) { }
  send(value: T) {
    for (const receiver of this.listeners) {
      if (receiver.queue.length === this.capacity) {
        receiver.queue.shift();
        receiver.lagged = true;
      }
      receiver.queue.push(value);
      receiver.wake?.();
      receiver.wake = null;
    }
  }
  subscribe(): AsyncIterableIterator<T> & AsyncDisposable {
    const receiver = {
      queue: [] as T[],
      wake: null as (() => void) | null,
      lagged: false,
    };
    this.listeners.add(receiver);
    let closed = false;
    const stream: AsyncIterableIterator<T> & AsyncDisposable = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next: async () => {
        while (!closed && receiver.queue.length === 0) {
          await new Promise<void>(resolve => {
            receiver.wake = resolve;
          });
        }
        if (receiver.lagged) {
          receiver.lagged = false;
          throw new Error('broadcast receiver lagged');
        }
        return closed ? { done: true, value: undefined } : { done: false, value: receiver.queue.shift()! };
      },
      [Symbol.asyncDispose]: async () => {
        closed = true;
        this.listeners.delete(receiver);
        receiver.wake?.();
      },
    };
    return stream;
  }
}

export class CodexAppServerManager implements AsyncDisposable {
  private nextId = 1n;
  readonly pending: Pending = new Map();
  readonly notifications = new Broadcast<unknown>(1024);
  readonly processLock = new AsyncMutex();
  private startLock = new AsyncMutex();
  readonly authLock = new AsyncMutex();
  readonly authEpoch = new WatchValue<string>(randomUUID());
  readonly process: {
    generation: string;
    child: ChildProcessWithoutNullStreams | null;
    stdin: Writable | null;
    initialized: boolean;
  } = {
    generation: '00000000-0000-0000-0000-000000000000',
    child: null,
    stdin: null,
    initialized: false,
  };
  constructor(readonly codexPath: string, readonly codexHome: string, readonly workRoot: string, private readonly applicationVersion: string) { }
  clone() {
    return this;
  }
  static async fromApp(app: AppHandle): Promise<CodexAppServerManager> {
    const resource = app.resolveResource('codex/codex');
    const development = join(app.developmentDirectory(), '.generated/codex/codex');
    let available = false;
    try {
      available = (await stat(resource)).isFile();
    } catch { }
    const data = app.appDataDirectory();
    return new CodexAppServerManager(available ? resource : development, join(data, 'codex'), join(data, 'cache/codex-research-work'), app.version());
  }
  private async ensureStarted(): Promise<void> {
    await using start = await this.startLock.lock();
    {
      await using lock = await this.processLock.lock();
      if (this.process.initialized)
        return;
    }
    let executable = false;
    try {
      executable = (await stat(this.codexPath)).isFile();
    } catch { }
    if (!executable)
      throw new AiError('InvalidInput', '未找到应用内置 Codex 运行时，请重新安装或更新应用');
    await createPrivateDirectory(this.codexHome);
    await createPrivateDirectory(this.workRoot);
    const environment: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: this.codexHome };
    delete environment.CODEX_API_KEY;
    delete environment.OPENAI_API_KEY;
    delete environment.CODEX_ACCESS_TOKEN;
    const child = spawn(this.codexPath, ['app-server', '--stdio', '-c', 'cli_auth_credentials_store="file"'], { env: environment, stdio: 'pipe' });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', () => reject(new AiError('TemporaryUnavailable')));
    });
    const generation = randomUUID();
    {
      await using lock = await this.processLock.lock();
      failPending(this);
      this.process.generation = generation;
      this.process.child = child;
      this.process.stdin = child.stdin;
    }
    void spawnReader(this, child.stdout, generation);
    void (async () => {
      const lines = createInterface({ input: child.stderr, crlfDelay: Infinity });
      try {
        for await (const _ of lines) { }
      } catch { }
      finally {
        lines.close();
      }
    })();
    try {
      await this.requestStarted('initialize', {
        clientInfo: {
          name: 'research_assistant',
          title: 'Research Assistant',
          version: this.applicationVersion,
        },
        capabilities: { experimentalApi: true },
      }, REQUEST_TIMEOUT);
    } catch (cause) {
      await this.stop();
      throw cause;
    }
    await this.notifyStarted('initialized', {});
    await using lock = await this.processLock.lock();
    if (this.process.generation !== generation || this.process.stdin === null) {
      throw new AiError('TemporaryUnavailable');
    }
    this.process.initialized = true;
  }
  private async request(method: string, params: unknown, timeout: number) {
    if (!authRpcMethodAllowed(method)) {
      throw new AiError('InvalidInput', 'Codex app-server 仅允许认证桥接 RPC');
    }
    await this.ensureStarted();
    return this.requestStarted(method, params, timeout);
  }
  authStatus() {
    return this.request('getAuthStatus', { includeToken: true, refreshToken: true }, REQUEST_TIMEOUT);
  }
  private async requestStarted(method: string, params: unknown, timeout: number, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    const id = this.nextId;
    this.nextId = BigInt.asUintN(64, id + 1n);
    const { promise: response, resolve, reject } = Promise.withResolvers<unknown>();
    using pending = PendingRequest.register(this.pending, id, { resolve, reject });
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A canceled observer drops only its registration. An accepted Node write
    // retains the same process lease until its physical callback settles.
    const write = this.write({
      id: Number(id),
      method,
      params,
    }, signal);
    const observedResponse = response.catch(cause => {
      throw cause;
    });
    observedResponse.catch(() => { }); // The reader may fail before the pipe write settles.
    try {
      await waitOwned(write, signal);
      return await waitOwned(Promise.race([
        observedResponse,
        new Promise<never>((_, no) => {
          timer = setTimeout(() => no(new AiError('Timeout')), timeout);
        }),
      ]), signal);
    } finally {
      if (timer !== undefined)
        clearTimeout(timer);
    }
  }
  private notifyStarted(method: string, params: unknown) {
    return this.write({ method, params });
  }
  private async write(message: unknown, signal?: AbortSignal): Promise<void> {
    let bytes: string;
    try {
      bytes = JSON.stringify(message) + '\n';
    } catch {
      throw new AiError('TemporaryUnavailable');
    }
    await using lock = await this.processLock.lock(signal);
    signal?.throwIfAborted();
    const stdin = this.process.stdin;
    if (!stdin)
      throw new AiError('TemporaryUnavailable');
    await new Promise<void>((resolve, reject) => stdin.write(bytes, cause => cause ? reject(new AiError('TemporaryUnavailable')) : resolve()));
  }
  async accountStatus(): Promise<ChatGptAccountStatus> {
    await this.ensureStarted();
    let account: AccountProbe;
    try {
      account = {
        ok: true,
        value: await this.requestStarted('account/read', { refreshToken: false }, REQUEST_TIMEOUT),
      };
    } catch (cause) {
      account = { ok: false, error: cause };
    }
    let credential: unknown | null = null;
    try {
      credential = await this.requestStarted('getAuthStatus', { includeToken: true, refreshToken: true }, REQUEST_TIMEOUT);
    } catch { /* Original Option probe: account failure is retained separately. */ }
    return accountStatusFromProbes(account, credential);
  }
  async startLogin(): Promise<ChatGptLoginStart> {
    this.authEpoch.sendReplace(randomUUID());
    await using auth = await this.authLock.lock();
    this.authEpoch.sendReplace(randomUUID());
    const result = await this.request('account/login/start', {
      type: 'chatgpt',
      useHostedLoginSuccessPage: true,
      appBrand: 'chatgpt',
    }, REQUEST_TIMEOUT);
    if (typeof result !== 'object' || result === null || !('loginId' in result) || typeof result.loginId !== 'string' || !('authUrl' in result) || typeof result.authUrl !== 'string' || !authUrlAllowed(result.authUrl)) {
      throw new AiError('Provider', 'invalid_response');
    }
    return { loginId: result.loginId, authUrl: result.authUrl };
  }
  async cancelLogin(loginId: string): Promise<void> {
    if (loginId.trim() === '')
      return;
    await this.request('account/login/cancel', { loginId }, REQUEST_TIMEOUT);
  }
  async logout(): Promise<void> {
    this.authEpoch.sendReplace(randomUUID());
    await using auth = await this.authLock.lock();
    this.authEpoch.sendReplace(randomUUID());
    await this.request('account/logout', {}, REQUEST_TIMEOUT);
  }
  async stop(): Promise<void> {
    await using lock = await this.processLock.lock();
    this.process.generation = randomUUID();
    this.authEpoch.sendReplace(randomUUID());
    failPending(this);
    this.process.initialized = false;
    this.process.stdin = null;
    const child = this.process.child;
    this.process.child = null;
    if (child) {
      child.kill('SIGKILL');
      await new Promise<void>(resolve => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
        } else {
          child.once('exit', () => resolve());
        }
      });
    }
  }
  async [Symbol.asyncDispose]() {
    if (this.authEpoch.isClosed())
      return;
    try {
      await this.stop();
    } finally {
      this.authEpoch.close();
    }
  }
}

export function hasManagedCredential(value: any): boolean {
  return value?.authMethod === 'chatgpt' && value?.requiresOpenaiAuth === true && typeof value?.authToken === 'string' && value.authToken.length > 0;
}

export function authUrlAllowed(value: string): boolean {
  try {
    const url = new URL(value), host = url.hostname;
    return url.protocol === 'https:' && (host === 'openai.com' || host.endsWith('.openai.com') || host === 'chatgpt.com' || host.endsWith('.chatgpt.com')) && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}
export type AccountProbe = {
  readonly ok: true;
  readonly value: unknown;
} | {
  readonly ok: false;
  readonly error: unknown;
};

export function accountStatusFromProbes(probe: AccountProbe, credential: unknown | null): ChatGptAccountStatus {
  if (!probe.ok && credential === null)
    throw probe.error;
  const result = probe.ok ? probe.value : null;
  const account = typeof result === 'object' && result !== null && 'account' in result ? result.account : null;
  const authType = typeof account === 'object' && account !== null && 'type' in account && typeof account.type === 'string' ? account.type : '';
  const email = typeof account === 'object' && account !== null && 'email' in account && typeof account.email === 'string' ? account.email : null;
  const planType = typeof account === 'object' && account !== null && 'planType' in account && typeof account.planType === 'string' ? account.planType : null;
  return {
    runtimeAvailable: true,
    configured: authType === 'chatgpt' && hasManagedCredential(credential),
    authType,
    email,
    planType,
  };
}

export function authRpcMethodAllowed(method: string): boolean {
  return [
    "initialize",
    "account/read",
    "account/login/start",
    "account/login/cancel",
    "account/logout",
    "getAuthStatus",
  ].includes(method);
}

export async function createPrivateDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { recursive: true });
    if (process.platform !== 'win32')
      await chmod(path, 0o700);
  } catch (cause) {
    if (!(cause instanceof Error))
      throw cause;
    throw new AiError('CredentialIo', cause);
  }
}
