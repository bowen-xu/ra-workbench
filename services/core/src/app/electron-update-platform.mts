import type {ApplicationUpdatePlatform, OfficialPoll, OfficialResult, OfficialUpdate, OfficialUpdateError, OfficialUpdateFuture} from '../application-update/platform.mts';
import type {HostOperation} from './electron-protocol.mts';

interface HostUpdate {readonly token: string; readonly version: string}
interface HostDownload {readonly token: string; readonly version: string; readonly bytes: Uint8Array}
type HostCall = (operation: HostOperation) => Promise<unknown>;

function record(value: unknown): value is Record<string, unknown> {return value !== null && typeof value === 'object' && !Array.isArray(value);}
function error(kind: OfficialUpdateError['kind'], message?: string): OfficialUpdateError {return {kind, ...(message === undefined ? {} : {message})};}
function hostUpdate(value: unknown): HostUpdate | null {if (value === null) return null; if (!record(value) || typeof value.token !== 'string' || typeof value.version !== 'string') throw new Error('CORE_UPDATER_CHECK_INVALID'); return {token: value.token, version: value.version};}
function hostDownload(value: unknown): HostDownload {if (!record(value) || typeof value.token !== 'string' || typeof value.version !== 'string' || !(value.bytes instanceof Uint8Array)) throw new Error('CORE_UPDATER_DOWNLOAD_INVALID'); return {token: value.token, version: value.version, bytes: value.bytes};}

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
    try {const value = await this.host({name: 'application-update-install', token: this.token, bytes}); if (!record(value) || value.joined !== true) return {joined: false}; return {joined: true, result: {ok: false, error: error('Other', 'Electron 安装器尚未接入')}};} catch (cause) {return {joined: true, result: {ok: false, error: error('Other', cause instanceof Error ? cause.message : String(cause))}};}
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
  restart(): never {throw Object.assign(new Error('UPDATE_RESTART_NOT_CONNECTED'), {code: 'UPDATE_RESTART_NOT_CONNECTED'});}
}
