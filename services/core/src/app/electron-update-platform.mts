import type {ApplicationUpdatePlatform, OfficialPoll, OfficialResult, OfficialUpdate, OfficialUpdateError, OfficialUpdateFuture} from '../application-update/platform.mts';
import type {HostOperation} from './electron-protocol.mts';

interface HostUpdate {readonly token: string; readonly version: string}
interface HostDownloadReceipt {
  readonly token: string;
  readonly version: string;
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly hostStaged: boolean;
}
type HostCall = (operation: HostOperation) => Promise<unknown>;
type ProgressListener = (chunkLength: number, totalBytes: bigint | null) => void;

function record(value: unknown): value is Record<string, unknown> {return value !== null && typeof value === 'object' && !Array.isArray(value);}
function error(kind: OfficialUpdateError['kind'], message?: string): OfficialUpdateError {return {kind, ...(message === undefined ? {} : {message})};}

export function mapHostUpdateError(cause: unknown): OfficialUpdateError {
  const code = record(cause) && typeof cause.code === 'string' ? cause.code : undefined;
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
  if (code !== undefined) {
    if (code.startsWith('MINISIGN_')) return {kind: 'Minisign'};
    if (code === 'UPDATER_MANIFEST_URL_MISSING' || code === 'UPDATER_PUBLIC_KEY_MISSING') return error('EmptyEndpoints', message);
    if (code === 'UPDATER_TARGET_MISSING') return {kind: 'TargetNotFound'};
    if (code === 'UPDATER_APP_NOT_FOUND') return {kind: 'BinaryNotFoundInArchive'};
    if (code === 'UPDATER_MANIFEST_HTTP' || code === 'UPDATER_ARCHIVE_HTTP') {
      const statusMatch = message ? /\bHTTP\s+(\d{3})\b/u.exec(message) : null;
      return {kind: 'Reqwest', status: statusMatch ? Number(statusMatch[1]) : null};
    }
    if (code === 'EACCES' || code === 'EPERM') return {kind: 'AuthenticationFailed'};
    if (code === 'AbortError' || code === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT') {
      return {kind: 'Reqwest', timeout: true};
    }
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ERR_CONNECTION_REFUSED') {
      return {kind: 'Reqwest', connect: true};
    }
  }
  if (message !== undefined) {
    if (/\bMINISIGN_/u.test(message)) return {kind: 'Minisign'};
    if (/\b(EACCES|EPERM)\b/u.test(message)) return {kind: 'AuthenticationFailed'};
    if (/\b(ECONNREFUSED|ERR_CONNECTION_REFUSED|ENOTFOUND)\b/u.test(message)) return {kind: 'Reqwest', connect: true};
    if (/\b(AbortError|TimeoutError|timed out)\b/iu.test(message)) return {kind: 'Reqwest', timeout: true};
    const httpMatch = /\bHTTP\s+(\d{3})\b/u.exec(message);
    if (httpMatch) return {kind: 'Reqwest', status: Number(httpMatch[1])};
  }
  return error('Other', code && message && !message.includes(code) ? `${message}（${code}）` : (message ?? code));
}

function hostUpdate(value: unknown): HostUpdate | null {
  if (value === null) return null;
  if (!record(value) || typeof value.token !== 'string' || typeof value.version !== 'string') throw new Error('CORE_UPDATER_CHECK_INVALID');
  return {token: value.token, version: value.version};
}

function hostDownload(value: unknown): HostDownloadReceipt {
  if (!record(value) || typeof value.token !== 'string' || typeof value.version !== 'string') {
    throw new Error('CORE_UPDATER_DOWNLOAD_INVALID');
  }
  // Preferred path: main process holds the verified DMG file on disk and sends
  // only a lightweight receipt across the Mojo utilityProcess IPC channel.
  if (typeof value.sizeBytes === 'number' && Number.isSafeInteger(value.sizeBytes) && value.sizeBytes >= 0 && typeof value.sha256 === 'string' && value.sha256.length > 0) {
    return {
      token: value.token,
      version: value.version,
      bytes: new TextEncoder().encode(value.sha256),
      sizeBytes: value.sizeBytes,
      hostStaged: true,
    };
  }
  // Legacy / small synthetic test fixture path where bytes were returned directly.
  if (value.bytes instanceof Uint8Array) {
    return {
      token: value.token,
      version: value.version,
      bytes: value.bytes,
      sizeBytes: value.bytes.byteLength,
      hostStaged: false,
    };
  }
  throw new Error('CORE_UPDATER_DOWNLOAD_INVALID');
}

function hostInstall(value: unknown): {readonly joined: true; readonly result: OfficialResult<void>} | {readonly joined: false} {
  if (!record(value) || typeof value.joined !== 'boolean') throw new Error('CORE_UPDATER_INSTALL_INVALID');
  if (!value.joined) return {joined: false};
  const result = value.result;
  if (!record(result) || typeof result.ok !== 'boolean') throw new Error('CORE_UPDATER_INSTALL_RESULT_INVALID');
  if (result.ok) return {joined: true, result: {ok: true, value: undefined}};
  if (!record(result.error) || typeof result.error.kind !== 'string') throw new Error('CORE_UPDATER_INSTALL_ERROR_INVALID');
  return {joined: true, result: {ok: false, error: result.error as unknown as OfficialUpdateError}};
}

class RetainedFuture<T> implements OfficialUpdateFuture<T> {
  private started = false; private result: T | undefined; private readonly waiters = new Set<() => void>();
  constructor(private readonly task: () => Promise<T>) {}
  poll(wake: () => void): OfficialPoll<T> {
    if (!this.started) {
      this.started = true;
      void this.task().then(value => {
        this.result = value;
        for (const waiter of this.waiters) waiter();
        this.waiters.clear();
      }, () => {
        for (const waiter of this.waiters) waiter();
        this.waiters.clear();
      });
    }
    if (this.result !== undefined) return {kind: 'ready', value: this.result};
    this.waiters.add(wake); return {kind: 'pending'};
  }
}

class HostOfficialUpdate implements OfficialUpdate {
  private hostStaged = false;
  constructor(
    private readonly host: HostCall,
    readonly version: string,
    private readonly token: string,
    private readonly progressListeners: Map<string, ProgressListener>,
  ) {}
  download(progress: (length: number, total: bigint | null) => void, finished: () => void): OfficialUpdateFuture<OfficialResult<Uint8Array>> {
    return new RetainedFuture(async () => {
      let reportedBytes = 0;
      this.progressListeners.set(this.token, (chunkLength, totalBytes) => {
        reportedBytes += chunkLength;
        progress(chunkLength, totalBytes);
      });
      try {
        const value = hostDownload(await this.host({name: 'application-update-download', token: this.token}));
        this.hostStaged = value.hostStaged;
        const remaining = value.sizeBytes - reportedBytes;
        if (remaining > 0) {
          progress(remaining, BigInt(value.sizeBytes));
        }
        finished();
        return {ok: true, value: value.bytes};
      } catch (cause) {
        return {ok: false, error: mapHostUpdateError(cause)};
      } finally {
        this.progressListeners.delete(this.token);
      }
    });
  }
  async install(bytes: Uint8Array): Promise<{joined: true; result: OfficialResult<void>} | {joined: false}> {
    try {
      const operation: HostOperation = this.hostStaged
        ? {name: 'application-update-install', token: this.token}
        : {name: 'application-update-install', token: this.token, bytes};
      return hostInstall(await this.host(operation));
    } catch (cause) {
      return {joined: true, result: {ok: false, error: mapHostUpdateError(cause)}};
    }
  }
}

/** Core-side proxy for the main-process feed/download verifier. The archive is
 * still owned by the main process; no renderer or utility process gets a URL,
 * public key, archive bytes, or installer handle. */
export class ElectronUpdatePlatform implements ApplicationUpdatePlatform {
  private readonly progressListeners = new Map<string, ProgressListener>();
  constructor(private readonly host: HostCall, private readonly currentVersion: string, private readonly publish: (status: import('../application-update.mts').UpdateStatus) => void) {}
  reportProgress(token: string, chunkLength: number, totalBytes: number | null): void {
    const listener = this.progressListeners.get(token);
    if (listener === undefined) return;
    listener(chunkLength, totalBytes === null ? null : BigInt(totalBytes));
  }
  async check(_timeoutMs: number): Promise<OfficialResult<OfficialUpdate | null>> {
    try {
      const value = await this.host({name: 'application-update-check', currentVersion: this.currentVersion});
      const update = hostUpdate(value);
      return {ok: true, value: update === null ? null : new HostOfficialUpdate(this.host, update.version, update.token, this.progressListeners)};
    } catch (cause) {
      return {ok: false, error: mapHostUpdateError(cause)};
    }
  }
  emit(_event: 'application-update-status', status: import('../application-update.mts').UpdateStatus): void {this.publish(status);}
  restart(): never {
    // The main process owns relaunch/exit. Fire the finite host operation and
    // preserve the original non-returning restart boundary for Core; the
    // utility process must not wait for a response from a process that is
    // already handing control to Electron's relaunch path.
    void this.host({name: 'application-update-restart'}).catch(() => undefined);
    throw Object.assign(new Error('UPDATE_RESTART_REQUESTED'), {code: 'UPDATE_RESTART_REQUESTED'});
  }
}
