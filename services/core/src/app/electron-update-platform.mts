import type {ApplicationUpdatePlatform, OfficialPoll, OfficialResult, OfficialUpdate, OfficialUpdateError, OfficialUpdateFuture} from '../application-update/platform.mts';
import type {HostOperation} from './electron-protocol.mts';

interface HostUpdate {readonly token: string; readonly version: string}
interface HostDownload {readonly token: string; readonly version: string; readonly bytes: Uint8Array}
type HostCall = (operation: HostOperation) => Promise<unknown>;

function record(value: unknown): value is Record<string, unknown> {return value !== null && typeof value === 'object' && !Array.isArray(value);}
function error(kind: OfficialUpdateError['kind'], message?: string): OfficialUpdateError {return {kind, ...(message === undefined ? {} : {message})};}
function hostUpdate(value: unknown): HostUpdate | null {if (value === null) return null; if (!record(value) || typeof value.token !== 'string' || typeof value.version !== 'string') throw new Error('CORE_UPDATER_CHECK_INVALID'); return {token: value.token, version: value.version};}
function hostDownload(value: unknown): HostDownload {if (!record(value) || typeof value.token !== 'string' || typeof value.version !== 'string' || !(value.bytes instanceof Uint8Array)) throw new Error('CORE_UPDATER_DOWNLOAD_INVALID'); return {token: value.token, version: value.version, bytes: value.bytes};}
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
    if (!this.started) {this.started = true; void this.task().then(value => {this.result = value; for (const waiter of this.waiters) waiter(); this.waiters.clear();}, () => {for (const waiter of this.waiters) waiter(); this.waiters.clear();});}
    if (this.result !== undefined) return {kind: 'ready', value: this.result};
    this.waiters.add(wake); return {kind: 'pending'};
  }
}

class HostOfficialUpdate implements OfficialUpdate {
  constructor(private readonly host: HostCall, readonly version: string, private readonly token: string) {}
  download(progress: (length: number, total: bigint | null) => void, finished: () => void): OfficialUpdateFuture<OfficialResult<Uint8Array>> {
    return new RetainedFuture(async () => {try {const value = hostDownload(await this.host({name: 'application-update-download', token: this.token})); progress(value.bytes.byteLength, BigInt(value.bytes.byteLength)); finished(); return {ok: true, value: value.bytes};} catch (cause) {return {ok: false, error: error('Other', cause instanceof Error ? cause.message : String(cause))};}});
  }
  async install(bytes: Uint8Array): Promise<{joined: true; result: OfficialResult<void>} | {joined: false}> {
    try {return hostInstall(await this.host({name: 'application-update-install', token: this.token, bytes}));}
    catch (cause) {return {joined: true, result: {ok: false, error: error('Other', cause instanceof Error ? cause.message : String(cause))}};}
  }
}

/** Core-side proxy for the main-process feed/download verifier. The archive is
 * still owned by the main process; no renderer or utility process gets a URL,
 * public key, or installer handle. */
export class ElectronUpdatePlatform implements ApplicationUpdatePlatform {
  constructor(private readonly host: HostCall, private readonly currentVersion: string, private readonly publish: (status: import('../application-update.mts').UpdateStatus) => void) {}
  async check(timeoutMs: number): Promise<OfficialResult<OfficialUpdate | null>> {
    try {const value = await this.host({name: 'application-update-check', currentVersion: this.currentVersion}); const update = hostUpdate(value); return {ok: true, value: update === null ? null : new HostOfficialUpdate(this.host, update.version, update.token)};} catch (cause) {return {ok: false, error: error('Other', cause instanceof Error ? cause.message : String(cause))};}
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
