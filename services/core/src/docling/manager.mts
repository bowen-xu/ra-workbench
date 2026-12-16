import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { executionIdentity } from './model-resources.mts';
import type { ModelManifest } from './model-resources.mts';
import { AsyncMutex } from '../storage/synchronization.mts';
import { DoclingError } from './error.mts';
import { STARTUP_TIMEOUT_MS, acquireStartLock, cleanupFailedStart, createPrivateDirectory,
  processIsAlive, recordedPidIsAlive, spawnDaemon } from './launcher.mts';
import { openLease, runLeaseLoop } from './lease.mts';
import type { DoclingPingResult, DoclingServiceStatus, DoclingSettings, JsonValue } from './model.mts';
import { ModelResources } from './models.mts';
import { PROTOCOL_VERSION, SCHEMA_VERSION, STATUS_PATH, DaemonStatusSerde, readRegistry,
  validateModelIdentity, validateRegistry, validateStatus } from './protocol.mts';
import type { DaemonStatus, RegistryRecord } from './protocol.mts';
import type { ParseControl } from './task-control.mts';
import { convertPdf } from './manager/conversion.mts';
import * as lifecycle from './manager/lifecycle.mts';
import { deleteModels } from './manager/storage.mts';
import { clearManagerPageCache, pageCacheDirectory, pageCacheStorageBytes } from './page-cache.mts';
import type { PageCacheClearReport } from './page-cache.mts';

export const REGISTRY_FILE_NAME = 'docling-service.json';
export const TOKEN_FILE_NAME = 'docling-service.token';
export const START_LOCK_FILE_NAME = 'docling-start.lock';
export interface RunningDoclingService {
  baseUrl: string; token: string; port: number; instanceId: string; pid: number; leaseId: string; modelIdentity: string | null;
}
interface RuntimeState {
  service: RunningDoclingService | null; state: string; lastError: string | null;
  activeClientCount: number | null; activeRequestCount: number | null;
  manuallyDisconnected: boolean; generation: bigint; lastInstanceId: string | null;
}
interface LeaseSession { generation: bigint; stop: AbortController; task: Promise<void> }
export interface DoclingAppPaths { homeDirectory(): string | Promise<string>; resolveResource(path: string): string | Promise<string> }

/** One App backend owns one client identity and authenticated shared-service lease. */
export class DoclingServiceManager {
  readonly state: RuntimeState = { service: null, state: 'disconnected', lastError: null, activeClientCount: null,
    activeRequestCount: null, manuallyDisconnected: false, generation: 0n, lastInstanceId: null };
  session: LeaseSession | null = null;
  readonly connectLock = new AsyncMutex(undefined);
  readonly registryPath: string; readonly tokenPath: string; readonly startLockPath: string;
  readonly clientId = randomUUID(); readonly models: ModelResources;
  selectedModels: readonly [ModelManifest, string] | null = null;
  startupAttempted = false;
  constructor(readonly serviceDirectory: string, readonly daemonScriptPath: string) {
    this.registryPath = join(serviceDirectory, REGISTRY_FILE_NAME); this.tokenPath = join(serviceDirectory, TOKEN_FILE_NAME);
    this.startLockPath = join(serviceDirectory, START_LOCK_FILE_NAME);
    this.models = ModelResources.native(join(serviceDirectory, 'models'), daemonScriptPath);
  }
  static fromPaths(serviceDirectory: string, daemonScriptPath: string): DoclingServiceManager { return new DoclingServiceManager(serviceDirectory, daemonScriptPath); }
  static async fromApp(app: DoclingAppPaths): Promise<DoclingServiceManager> {
    const directory = join(await app.homeDirectory(), '.research-assistant', 'services', 'docling-rs-v2');
    await createPrivateDirectory(directory);
    const executable = process.platform === 'win32' ? 'research-docling-daemon.exe' : 'research-docling-daemon';
    return new DoclingServiceManager(directory, await app.resolveResource(`docling/${executable}`));
  }
  status(): DoclingServiceStatus {
    const service = this.state.service;
    return { state: this.state.state, baseUrl: service?.baseUrl ?? null, port: service?.port ?? null,
      pid: service?.pid ?? null, instanceId: service?.instanceId ?? null, lastError: this.state.lastError,
      registryPath: this.discoveryPath(this.registryPath), activeClientCount: this.state.activeClientCount,
      activeRequestCount: this.state.activeRequestCount };
  }
  async refreshedStatus(): Promise<DoclingServiceStatus> {
    const service = await this.currentConnected();
    if (service) {
      try {
        const status = await this.fetchStatusAt(service.baseUrl, service.token);
        if (status.schemaVersion === SCHEMA_VERSION && status.protocolVersion === PROTOCOL_VERSION
          && status.serviceInstanceId === service.instanceId && status.state === 'ready') {
          this.updateInstanceCounts(service.instanceId, status.activeClientCount, status.activeRequestCount);
        }
      } catch (cause) { if (!(cause instanceof Error)) throw cause; }
    }
    return this.status();
  }
  async ping(): Promise<DoclingPingResult> {
    const service = await this.currentConnected(); if (!service) throw new DoclingError('Disconnected');
    const started = process.hrtime.bigint(); const status = await this.fetchStatusAt(service.baseUrl, service.token);
    if (status.schemaVersion !== SCHEMA_VERSION || status.protocolVersion !== PROTOCOL_VERSION) throw new DoclingError('Incompatible', 'Docling daemon Ping 返回了不兼容的协议版本');
    if (status.serviceInstanceId !== service.instanceId || status.state !== 'ready') throw new DoclingError('Unresponsive', 'Docling daemon Ping 返回了不匹配的实例或状态');
    this.updateInstanceCounts(service.instanceId, status.activeClientCount, status.activeRequestCount);
    const milliseconds = (process.hrtime.bigint() - started) / 1_000_000n;
    return { status: this.status(), latencyMs: milliseconds > 18446744073709551615n ? 18446744073709551615n : milliseconds };
  }
  async requireConnected(settings: DoclingSettings): Promise<RunningDoclingService> {
    if (!settings.enabled) throw new DoclingError('Disabled');
    const lock = await this.connectLock.acquire();
    try { const service = await this.currentConnected(); if (!service) throw new DoclingError('ManualStartRequired'); return service; }
    finally { lock.release(); }
  }
  async disconnect(): Promise<boolean> {
    const session = this.session; this.session = null;
    Object.assign(this.state, { manuallyDisconnected: true, service: null, state: 'disconnected', lastError: null,
      activeClientCount: null, activeRequestCount: null });
    if (!session) return false;
    session.stop.abort();
    const timeout = new AbortController();
    try { await Promise.race([session.task, delay(2000, undefined, { signal: timeout.signal })]); }
    finally { timeout.abort(); }
    return true;
  }
  async connect(settings: DoclingSettings, explicit: boolean): Promise<RunningDoclingService> {
    if (!settings.enabled) throw new DoclingError('Disabled');
    if (explicit) this.state.manuallyDisconnected = false;
    if (!explicit && this.state.manuallyDisconnected) throw new DoclingError('Disconnected');
    const current = await this.currentConnected(); if (current) return current;
    const lock = await this.connectLock.acquire();
    try {
      const current = await this.currentConnected(); if (current) return current;
      try { this.selectedModels = await this.models.current(); }
      catch (cause) { this.setState('models_unavailable', String(cause)); throw cause; }
      this.session?.stop.abort(); this.session = null; this.setState('discovering', null);
      const found = await this.discoverAndConnect(settings, explicit); if (found) return found;
      if (!explicit) {
        const error = new DoclingError('ManualStartRequired'); this.setState('disconnected', error.message); throw error;
      }
      const lockPath = this.discoveryPath(this.startLockPath); await createPrivateDirectory(dirname(lockPath));
      const startup = await acquireStartLock(lockPath);
      try {
        const found = await this.discoverAndConnect(settings, true); if (found) return found;
        this.setState('starting', null); return await this.startDaemonAndConnect(settings);
      } finally { await startup.close(); }
    } finally { lock.release(); }
  }
  async discoverAndConnect(settings: DoclingSettings, explicit: boolean): Promise<RunningDoclingService | null> {
    let record: RegistryRecord | null;
    try { record = await readRegistry(this.discoveryPath(this.registryPath)); if (!record) return null; }
    catch (cause) {
      if (await recordedPidIsAlive(this.discoveryPath(this.registryPath))) { this.setState('incompatible', String(cause)); throw cause; }
      await this.clearStaleFiles(); return null;
    }
    if (!explicit && !this.matchesPreviousInstance(record.serviceInstanceId)) {
      const error = new DoclingError('ManualStartRequired'); this.setState('disconnected', error.message); throw error;
    }
    try { validateRegistry(record); }
    catch (cause) {
      if (processIsAlive(record.pid)) { this.setState('incompatible', String(cause)); throw cause; }
      await this.clearStaleFiles(); return null;
    }
    let token: string;
    try { token = (await readFile(this.discoveryPath(this.tokenPath), 'utf8')).trim(); if (!token) throw new Error('empty token'); }
    catch (cause) {
      if (processIsAlive(record.pid)) {
        const error = new DoclingError('Unresponsive', 'Docling daemon token 文件缺失', { cause }); this.setState('unresponsive', error.message); throw error;
      }
      await this.clearStaleFiles(); return null;
    }
    let daemonStatus: DaemonStatus;
    try { daemonStatus = await this.fetchStatus(record, token); }
    catch (cause) {
      if (processIsAlive(record.pid)) {
        const error = new DoclingError('Unresponsive', String(cause), { cause }); this.setState('unresponsive', error.message); throw error;
      }
      await this.clearStaleFiles(); return null;
    }
    try {
      validateStatus(record, daemonStatus); const expected = this.selectedModelIdentity();
      if (expected) validateModelIdentity(record, daemonStatus, expected);
    } catch (cause) { this.setState(cause instanceof DoclingError && cause.kind === 'Incompatible' ? 'incompatible' : 'unresponsive', String(cause)); throw cause; }
    try { return await this.openLease(record, token, settings); }
    catch (cause) { this.setState('unresponsive', String(cause)); throw cause; }
  }
  fetchStatus(record: RegistryRecord, token: string): Promise<DaemonStatus> { return this.fetchStatusAt(record.httpBaseUrl, token); }
  async fetchStatusAt(baseUrl: string, token: string): Promise<DaemonStatus> {
    let response: Response;
    try { response = await fetch(`${baseUrl}${STATUS_PATH}`, { headers: { 'X-Api-Key': token }, signal: AbortSignal.timeout(2000) }); }
    catch (cause) { throw new DoclingError('Request', String(cause), { cause }); }
    if (!response.ok) throw new DoclingError('Request', `Docling daemon status HTTP ${response.status}`);
    try { return DaemonStatusSerde.decode(new Uint8Array(await response.arrayBuffer())); }
    catch (cause) { throw new DoclingError('InvalidResponse', String(cause), { cause }); }
  }
  async openLease(record: RegistryRecord, token: string, settings: DoclingSettings): Promise<RunningDoclingService> {
    const [socket, granted] = await openLease(record.websocketUrl, token, this.clientId, record.serviceInstanceId);
    const port = Number(new URL(record.httpBaseUrl).port);
    if (!port) { socket.close(); throw new DoclingError('InvalidRegistry', 'Docling base URL 缺少端口'); }
    const service: RunningDoclingService = { baseUrl: record.httpBaseUrl, token, port, instanceId: record.serviceInstanceId,
      pid: record.pid, leaseId: granted.leaseId, modelIdentity: this.selectedModelIdentity() };
    const generation = ++this.state.generation;
    Object.assign(this.state, { state: 'connected', lastInstanceId: service.instanceId, service, lastError: null,
      activeClientCount: Math.max(1, granted.activeClientCount), activeRequestCount: granted.activeRequestCount });
    const stop = new AbortController();
    const task = runLeaseLoop(socket, service.leaseId, granted.heartbeatIntervalMs, granted.leaseTimeoutMs, stop.signal,
      (clients, requests) => this.updateCounts(generation, clients, requests))
      .then(failure => this.leaseFinished(generation, failure, settings));
    this.session = { generation, stop, task }; return { ...service };
  }
  async startDaemonAndConnect(settings: DoclingSettings): Promise<RunningDoclingService> {
    if (!this.selectedModels) throw new DoclingError('Disconnected');
    const registry = this.discoveryPath(this.registryPath), token = this.discoveryPath(this.tokenPath), directory = dirname(registry);
    await createPrivateDirectory(directory);
    const child = await spawnDaemon(settings, this.daemonScriptPath, registry, token, directory, this.selectedModels[1], this.serviceDirectory);
    const started = performance.now();
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) {
        const error = new DoclingError('Start', `Docling 启动后退出（${child.exitCode ?? child.signalCode}）；请检查 FP32 模型资源与解析程序`);
        this.setState('disconnected', error.message); throw error;
      }
      try { const service = await this.discoverAndConnect(settings, true); if (service) return service; }
      catch (cause) { if (!(cause instanceof DoclingError && cause.kind === 'Unresponsive')) { await cleanupFailedStart(child); throw cause; } }
      if (performance.now() - started >= STARTUP_TIMEOUT_MS) {
        await cleanupFailedStart(child); const error = new DoclingError('StartupTimeout'); this.setState('disconnected', error.message); throw error;
      }
      await delay(250);
    }
  }
  modelResources(): ModelResources { return this.models; }
  async modelIdentity(): Promise<string> { return executionIdentity((await this.models.current())[0]); }
  startOnAppStart(settings: DoclingSettings) { return lifecycle.startOnAppStart(this, settings); }
  startService(settings: DoclingSettings) { return lifecycle.startService(this, settings); }
  matchesPreviousInstance(candidate: string) { return lifecycle.matchesPreviousInstance(this, candidate); }
  discoveryPath(base: string) { return lifecycle.discoveryPath(this, base); }
  selectedModelIdentity() { return lifecycle.selectedModelIdentity(this); }
  currentConnected() { return lifecycle.currentConnected(this); }
  leaseFinished(generation: bigint, failure: string | null, settings: DoclingSettings) { return lifecycle.leaseFinished(this, generation, failure, settings); }
  setState(state: string, lastError: string | null) { lifecycle.setState(this, state, lastError); }
  updateCounts(generation: bigint, clients: number | null, requests: number | null) { lifecycle.updateCounts(this, generation, clients, requests); }
  updateInstanceCounts(instanceId: string, clients: number | null, requests: number | null) { lifecycle.updateInstanceCounts(this, instanceId, clients, requests); }
  clearStaleFiles() { return lifecycle.clearStaleFiles(this); }
  deleteModels() { return deleteModels(this); }
  pageCacheDirectory(): string { return pageCacheDirectory(this.serviceDirectory); }
  pageCacheBytes(): Promise<bigint> { return pageCacheStorageBytes(this.pageCacheDirectory()); }
  clearPageCache(): Promise<PageCacheClearReport> { return clearManagerPageCache(this); }
  convertPdf(service: RunningDoclingService, filePath: string, displayName: string, timeoutMs: bigint, control: ParseControl): Promise<JsonValue> {
    return convertPdf(this, service, filePath, displayName, timeoutMs, control);
  }
  dispose(): void { this.session?.stop.abort(); this.session = null; }
}
