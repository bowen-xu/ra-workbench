// Original core/runtime_plugins/mod.rs, Workbench c54f796.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AsyncMutex} from '../storage/synchronization.mts';
import type {StagingSession} from './native/staging.mts';
import {OwnedTask} from './native/owned-task.mts';
import {ManagedPlugins, managedPlugins, installManagedPlugin, setManagedPlugin, enableManagedPlugin, exportManagedPlugin} from './management.mts';
import * as files from './files.mts';
import {discover} from './scan.mts';
export type {RuntimePluginPackage, RuntimePluginListing} from './index.wire.mts';
import type {RuntimePluginPackage, RuntimePluginListing} from './index.wire.mts';
import type {RuntimePluginError as RuntimePluginErrorWire} from './index.wire.mts';
export {RuntimePluginPackageSerde, RuntimePluginListingSerde} from './index.wire.mts';
export const MAX_CATALOG_SNAPSHOTS = 128;
export class RuntimePluginError extends Error {
  packageKey: string | null = null; resourcePath: string | null = null;
  constructor(readonly code: string, message: string) {super(message); this.name = 'RuntimePluginError';}
  static new(code: string, message: string): RuntimePluginError {return new RuntimePluginError(code, message);}
  resource(relative: string): this {this.resourcePath = relative; return this;}
  package(key: string): this {this.packageKey = key; return this;}
  clone(): RuntimePluginError {const value = new RuntimePluginError(this.code, this.message); value.packageKey = this.packageKey; value.resourcePath = this.resourcePath; return value;}
  httpStatus(): number {
    if (['runtime_plugin_package_unknown', 'runtime_plugin_resource_unknown', 'runtime_plugin_resource_missing'].includes(this.code)) return 404;
    if (this.code === 'runtime_plugin_resource_changed') return 409; if (this.code === 'runtime_plugin_resource_forbidden') return 403;
    if (['runtime_plugin_resource_limit', 'runtime_plugin_package_limit', 'runtime_plugin_catalog_limit'].includes(this.code)) return 413;
    if (this.code === 'runtime_plugin_platform_unsupported') return 501;
    return ['runtime_plugin_path_invalid', 'runtime_plugin_package_key_invalid', 'runtime_plugin_root_invalid', 'runtime_plugin_manifest_invalid', 'runtime_plugin_entry_missing', 'runtime_plugin_resource_unsupported'].includes(this.code) ? 400 : 500;
  }
  toJSON(): JsonValue {return {code: this.code, message: this.message, ...(this.packageKey === null ? {} : {packageKey: this.packageKey}), ...(this.resourcePath === null ? {} : {resource: this.resourcePath})};}
  toWire(): RuntimePluginErrorWire {return {code: this.code, message: this.message, packageKey: this.packageKey, resource: this.resourcePath};}
  override toString(): string {return `${this.code}: ${this.message}`;}
}
export interface RuntimePluginResource {readonly bytes: Uint8Array; readonly mimeType: string}
export interface FileSnapshot {readonly realPath: string; readonly sha256: string}
export interface PackageSnapshot {readonly configuredRoot: string; readonly controlledRoot: string; readonly directory: string; readonly realDirectory: string; readonly files: Map<string, FileSnapshot>}
export type Discovered = readonly [RuntimePluginPackage, PackageSnapshot][];
interface SharedCatalog {
  references: number;
  discoveryCount: bigint;
  selectionIncomplete: boolean;
  bundledRoot: string | null;
  /** Verified listing from the current process's startup managed-plugin scan,
   * reused by `startupListing()` when no mutable bundled/dev root is attached. */
  startupListing: RuntimePluginListing | null;
  readonly snapshots: AsyncMutex<Map<string, PackageSnapshot>>; readonly discovery: AsyncMutex<void>;
  management: ManagedPlugins | null; readonly nativeStaging: AsyncMutex<{session: StagingSession | null}>;
}
/** Snapshot identities survive rediscovery; construction itself does no filesystem work. */
export class RuntimePluginCatalog implements AsyncDisposable {
  private disposed = false;
  readonly shared: SharedCatalog;
  constructor(readonly root: string | null, shared?: SharedCatalog) {this.shared = shared ?? {references: 0, discoveryCount: 0n, selectionIncomplete:false, bundledRoot: null, startupListing: null, snapshots: new AsyncMutex(new Map()), discovery: new AsyncMutex(undefined), management: null, nativeStaging: new AsyncMutex({session: null})}; this.shared.references++;}
  /** Original cfg(test) count: actual discovery attempts, shared across clones. */
  get discoveryCount(): bigint {return this.shared.discoveryCount;}
  get nativeStaging() {return this.shared.nativeStaging;}
  clone(): RuntimePluginCatalog {return new RuntimePluginCatalog(this.root, this.shared);}
  attachBundledRoot(root: string): void {if (this.shared.bundledRoot === null) {this.shared.bundledRoot = root; this.shared.startupListing = null;}}
  markSelectionIncomplete(): void {this.shared.selectionIncomplete = true; this.shared.startupListing = null;}
  async attachManagedRoot(root: string, options?: {readonly deferCollect?: boolean}): Promise<void> {if (this.shared.management === null) {this.shared.management = await ManagedPlugins.open(root, options); this.shared.startupListing = null;}}
  scheduleManagedCollect(): AsyncDisposable {
    const manager = this.shared.management;
    if (manager === null) return {[Symbol.asyncDispose]: async () => {}};
    let cancelled = false;
    let running: Promise<void> | undefined;
    const timer = setTimeout(() => {
      if (cancelled) return;
      running = manager.collectStalePackages();
    }, 1_000);
    timer.unref?.();
    return {
      async [Symbol.asyncDispose]() {
        cancelled = true;
        clearTimeout(timer);
        if (running !== undefined) await running.catch(() => undefined);
      },
    };
  }
  manager(): ManagedPlugins {if (this.shared.management === null) throw RuntimePluginError.new('plugin_management_unavailable', '本地插件管理目录尚未初始化。'); return this.shared.management;}
  bundledPackages(): Promise<Discovered> {const root = this.root ?? this.shared.bundledRoot; return root === null ? Promise.resolve([]) : discover(root);}
  discover(): Promise<RuntimePluginListing> {return this.shared.discovery.run(async () => (await this.discoverLocked()).listing);}
  /** Returns the verified managed-plugin listing from this process's startup
   * scan without re-hashing immutable package directories when no unpackaged
   * bundled/development plugin packages are present. */
  startupListing(): Promise<RuntimePluginListing> {
    return this.shared.discovery.run(async () => {
      if (this.shared.management !== null && this.shared.startupListing !== null && (await this.bundledPackages()).length === 0) {
        return this.shared.startupListing;
      }
      return (await this.discoverLocked()).listing;
    });
  }
  invalidateStartupListing(): void {this.shared.startupListing = null;}
  /** The selection and its completeness are observed under one discovery lock. */
  discoverSelection(): Promise<{readonly listing: RuntimePluginListing; readonly complete: boolean}> {return this.shared.discovery.run(() => this.discoverLocked());}
  private async discoverLocked(): Promise<{readonly listing: RuntimePluginListing; readonly complete: boolean}> {
    this.shared.discoveryCount++;
    let discovered = await this.bundledPackages(), complete = !this.shared.selectionIncomplete;
    const hasUnpackagedDevPackages = discovered.length > 0;
    if (this.shared.management !== null) {const selected = await this.shared.management.selectWithCompleteness(discovered); discovered = selected.packages; complete = complete && selected.complete;}
    return this.shared.snapshots.run(async snapshots => {
      const additional = new Set(discovered.map(([package_]) => package_.packageKey).filter(key => !snapshots.has(key))).size;
      if (snapshots.size + additional > MAX_CATALOG_SNAPSHOTS) throw RuntimePluginError.new('runtime_plugin_catalog_limit', 'Core插件包目录最多保留128个内容快照；本次发现未接纳，已有快照保留。');
      const packages: RuntimePluginPackage[] = []; for (const [package_, snapshot] of discovered) {snapshots.set(package_.packageKey, snapshot); packages.push(package_);}
      const listing: RuntimePluginListing = {packages};
      if (!hasUnpackagedDevPackages && this.shared.management !== null) {
        this.shared.startupListing = listing;
      }
      return {listing, complete};
    });
  }
  async package(packageKey: string): Promise<RuntimePluginPackage> {
    const known = () => this.shared.snapshots.run(async snapshots => snapshots.has(packageKey));
    if (!await known()) await this.shared.discovery.run(async () => {if (!await known()) await this.discoverLocked();});
    const resource = await this.resource(packageKey, 'manifest.json'); let manifest: JsonValue;
    try {manifest = decodeJsonValue(resource.bytes);} catch {throw RuntimePluginError.new('runtime_plugin_manifest_invalid', '插件包manifest不是有效JSON。').package(packageKey);}
    return {packageKey, manifest};
  }
  async packageDirectory(packageKey: string): Promise<string | null> {
    const snapshot = await this.shared.snapshots.run(async snapshots => snapshots.get(packageKey));
    return snapshot?.realDirectory ?? null;
  }
  async resource(packageKey: string, relative: string): Promise<RuntimePluginResource> {
    if (!/^[a-f0-9]{64}$/u.test(packageKey)) throw RuntimePluginError.new('runtime_plugin_package_key_invalid', '插件包快照身份无效或尚未发现。');
    files.relativePath(relative); const snapshot = await this.shared.snapshots.run(async snapshots => snapshots.get(packageKey));
    if (snapshot === undefined) throw RuntimePluginError.new('runtime_plugin_package_unknown', '插件包快照尚未发现。').package(packageKey);
    const file = snapshot.files.get(relative); if (file === undefined) throw RuntimePluginError.new('runtime_plugin_resource_unknown', '资源不在已发现的插件包快照中。').package(packageKey).resource(relative);
    try {
      const root = await files.controlledRoot(snapshot.configuredRoot); if (root !== snapshot.controlledRoot || await files.directory(snapshot.directory, root) !== snapshot.realDirectory) throw files.changed(relative);
      const [realPath, bytes] = await files.read(snapshot.directory, snapshot.realDirectory, relative); if (realPath !== file.realPath || files.digest(bytes) !== file.sha256) throw files.changed(relative);
      return {bytes, mimeType: files.mimeType(relative)};
    } catch (cause) {if (cause instanceof RuntimePluginError) throw cause.package(packageKey); throw cause;}
  }
  managedPlugins() {return managedPlugins(this);}
  async installManagedPlugin(source: string, expectedRevision: string, accept?: (package_: RuntimePluginPackage) => void) {
    try {return await installManagedPlugin(this, source, expectedRevision, accept);} finally {this.invalidateStartupListing();}
  }
  async setManagedPlugin(id: string, enabled: boolean, removed: boolean, expectedRevision: string) {
    try {return await setManagedPlugin(this, id, enabled, removed, expectedRevision);} finally {this.invalidateStartupListing();}
  }
  async enableManagedPlugin(id: string, expectedRevision: string) {
    try {return await enableManagedPlugin(this, id, expectedRevision);} finally {this.invalidateStartupListing();}
  }
  exportManagedPlugin(id: string, destination: string) {
    return exportManagedPlugin(this, id, destination);
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.disposed) return; this.disposed = true;
    if (--this.shared.references !== 0) return;
    try {await this.shared.nativeStaging.run(async slot => {if (slot.session !== null) {await slot.session[Symbol.asyncDispose](); slot.session = null;}});}
    finally {await this.shared.management?.[Symbol.asyncDispose]();}
  }
}

/**
 * Strips heavy backend-only declarations (`data.statements`, `data.operations`,
 * `data.adopts`, `agent.tools`, `agent.contextSources`, etc.) before sending
 * package manifests over IPC to the renderer, keeping only frontend-needed
 * metadata (`data.backgroundWork` and `agent.submissionKinds`).
 * Reduces IPC payload size by >95% at scale (e.g. 476 KB -> ~4 KB per plugin).
 */
function slimManifestForFrontend(manifest: JsonValue): JsonValue {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return manifest;
  const record = manifest as Record<string, JsonValue>;
  if (!('data' in record) && !('agent' in record)) return manifest;
  const next: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'agent') {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const submissionKinds = (value as Record<string, JsonValue>).submissionKinds;
        if (Array.isArray(submissionKinds) && submissionKinds.length > 0) {
          next.agent = {submissionKinds};
        }
      }
      continue;
    }
    if (key === 'data') {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const backgroundWork = (value as Record<string, JsonValue>).backgroundWork;
        if (Array.isArray(backgroundWork) && backgroundWork.length > 0) {
          next.data = {backgroundWork};
        }
      }
      continue;
    }
    next[key] = value;
  }
  return next;
}

export async function listRuntimePluginPackages(catalog: RuntimePluginCatalog): Promise<RuntimePluginListing> {
  const task = new OwnedTask(async () => {
    try {
      const listing = await catalog.startupListing();
      return {Ok: {packages: listing.packages.map(pkg => ({packageKey: pkg.packageKey, manifest: slimManifestForFrontend(pkg.manifest)}))}} as const;
    } catch (cause) {if (cause instanceof RuntimePluginError) return {Err: cause} as const; throw cause;}
  });
  let result; try {result = await task.take();} catch {throw RuntimePluginError.new('runtime_plugin_worker_unavailable', '插件包目录读取任务未完成。');}
  if ('Err' in result) throw result.Err; return result.Ok;
}
