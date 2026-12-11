// Original core/runtime_plugins/management.rs, Workbench c54f796.
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {mkdir, readdir, readFile, rename, stat, unlink, open, type FileHandle} from 'node:fs/promises';
import {ZipFile} from 'yazl';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog, RuntimePluginError, type RuntimePluginPackage, type Discovered} from './index.mts';
import {requiredRequirements} from './requirements.mts';
import * as files from './files.mts';
import * as scan from './scan.mts';
import * as store from './management/store.mts';
import * as startupIndex from './management/startup-index.mts';
import * as install from './management/install.mts';
import {requireCoreCapabilities} from './management/capabilities.mts';
import type {ExportedPluginPackage, ManagedPluginListing, ManagedPluginRow} from './management.wire.mts';
export type {ExportedPluginPackage, ManagedPluginListing, ManagedPluginRow} from './management.wire.mts';
export {ExportedPluginPackageSerde, ManagedPluginListingSerde, ManagedPluginRowSerde} from './management.wire.mts';
type Startup = {Ok: {readonly registry: store.Registry; readonly revision: string}} | {Err: RuntimePluginError};
export class ManagedPlugins implements AsyncDisposable {
  private disposed = false;
  private constructor(readonly root: string, readonly startup: Startup, private readonly leases: readonly FileHandle[]) {}
  static async open(root: string, options?: {readonly deferCollect?: boolean}): Promise<ManagedPlugins> {
    const leases: FileHandle[] = []; let guard: store.RegistryGuard | undefined;
    try {
      guard = await store.registry(root);
      const activeKeys = [...guard.state.plugins.values()]
        .filter((row): row is store.Selection & {readonly packageKey: string} => row.enabled && !row.removed && row.packageKey !== null)
        .map(row => row.packageKey);
      const acquired = await Promise.allSettled(activeKeys.map(key => store.lease(guard!.root, key)));
      let leaseError: unknown;
      for (const item of acquired) {
        if (item.status === 'fulfilled') leases.push(item.value);
        else if (leaseError === undefined) leaseError = item.reason;
      }
      if (leaseError !== undefined) {
        await Promise.allSettled(leases.map(lease => lease.close()));
        leases.length = 0;
        throw leaseError;
      }
      if (options?.deferCollect !== true) {
        try {await store.collect(guard.root, guard.state);} catch (cause) {const failure = cause as RuntimePluginError; console.error(`插件缓存回收 [${failure.code}]：${failure.message}`);}
      }
      // Keep the manager on the same canonical path used by the filesystem
      // guards. Temporary upgrade paths may otherwise mix /var and /private/var
      // aliases on macOS and fail the recovery-journal boundary check.
      return new ManagedPlugins(guard.root, {Ok: {registry: store.cloneRegistry(guard.state), revision: guard.revision}}, leases);
    } catch (cause) {return new ManagedPlugins(root, {Err: cause as RuntimePluginError}, leases);}
    finally {await guard?.[Symbol.asyncDispose]();}
  }
  async collectStalePackages(): Promise<void> {
    if (this.disposed || 'Err' in this.startup) return;
    let guard: store.RegistryGuard | undefined;
    try {
      guard = await store.registry(this.root);
      await store.collect(guard.root, guard.state);
    } catch (cause) {
      const failure = cause as RuntimePluginError;
      console.error(`插件缓存回收 [${failure.code ?? 'runtime_plugin_gc_failed'}]：${failure.message ?? String(cause)}`);
    } finally {
      await guard?.[Symbol.asyncDispose]();
    }
  }
  async select(base: Discovered): Promise<Discovered> {return (await this.selectWithCompleteness(base)).packages;}
  /** A failed selected package is not evidence that it declared no kinds. */
  async selectWithCompleteness(base: Discovered): Promise<{readonly packages: Discovered; readonly complete: boolean}> {
    if ('Err' in this.startup) throw this.startup.Err.clone();
    const {registry, revision} = this.startup.Ok;
    const selected = base.filter(([package_]) => {
      const id = (package_.manifest as Record<string, unknown>)?.id, row = typeof id === 'string' ? registry.plugins.get(id) : undefined;
      return row === undefined || !row.removed && row.enabled && row.packageKey === null;
    });
    let complete = true;
    const activeInstalled: [string, string][] = [];
    for (const [id, row] of [...registry.plugins].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
      if (row.removed || !row.enabled) continue;
      if (row.packageKey === null) {
        if (!base.some(([package_]) => isJsonObject(package_.manifest) && package_.manifest.id === id)) complete = false;
        continue;
      }
      activeInstalled.push([id, row.packageKey]);
    }
    if (activeInstalled.length === 0) return {packages: selected, complete};
    let packagesRoot: string | undefined;
    try {packagesRoot = await files.controlledRoot(join(this.root, 'packages'));} catch {packagesRoot = undefined;}
    const cachedIndex = packagesRoot === undefined
      ? undefined
      : await startupIndex.loadStartupIndex(this.root, revision, packagesRoot);
    let missedIndex = cachedIndex === undefined;
    const verifiedForIndex: {readonly id: string; readonly discovered: Discovered[number]}[] = [];
    const readInstalled = await Promise.all(activeInstalled.map(async ([id, key]) => {
      const indexed = cachedIndex?.get(key);
      if (indexed !== undefined && indexed.id === id && packagesRoot !== undefined) {
        try {
          const actualDir = await files.directory(join(packagesRoot, key), packagesRoot);
          if (actualDir === indexed.discovered[1].realDirectory) {
            return {ok: true as const, id, value: indexed.discovered, fromIndex: true};
          }
        } catch {
          // Directory disappeared or changed; fall back to full read/error path.
        }
      }
      missedIndex = true;
      try {return {ok: true as const, id, value: await this.read(id, key), fromIndex: false};}
      catch (cause) {return {ok: false as const, id, cause, fromIndex: false};}
    }));
    for (const item of readInstalled) {
      if (item.ok) {
        selected.push(item.value);
        verifiedForIndex.push({id: item.id, discovered: item.value});
      } else {
        complete = false;
        const failure = item.cause as RuntimePluginError;
        console.error(`已安装插件 ${item.id} 无法加载 [${failure.code ?? 'runtime_plugin_unavailable'}]：${failure.message ?? String(item.cause)}`);
      }
    }
    if (missedIndex && complete && packagesRoot !== undefined && verifiedForIndex.length === activeInstalled.length) {
      await startupIndex.writeStartupIndex(this.root, revision, packagesRoot, verifiedForIndex);
    }
    return {packages: selected, complete};
  }
  async read(id: string, key: string): Promise<Discovered[number]> {
    const root = await files.controlledRoot(join(this.root, 'packages')); let discovered: Discovered[number];
    try {discovered = await scan.readPackage(join(root, key), root);} catch (cause) {throw (cause as RuntimePluginError).package(key);}
    if (discovered[0].packageKey !== key || install.identity(discovered[0]) !== id) throw RuntimePluginError.new('runtime_plugin_resource_changed', '已安装插件的内容身份发生变化。').package(key);
    return discovered;
  }
  async [Symbol.asyncDispose](): Promise<void> {if (this.disposed) return; this.disposed = true; const results = await Promise.allSettled(this.leases.map(lease => lease.close())); for (const result of results) if (result.status === 'rejected') throw result.reason;}
}
const MAX_DOC_BYTES = 128 * 1024;
const MAX_META_FILES = 512;
const MAX_META_DEPTH = 4;

interface PackagePresentationMeta {
  readonly updatedAt: string | null;
  readonly sizeBytes: number | null;
  readonly readmeMarkdown: string | null;
  readonly changelogMarkdown: string | null;
}

async function readFirstExistingText(dir: string, candidates: readonly string[]): Promise<string | null> {
  for (const relative of candidates) {
    try {
      const fullPath = join(dir, relative);
      const info = await stat(fullPath);
      if (!info.isFile()) continue;
      const raw = await readFile(fullPath);
      if (raw.byteLength <= MAX_DOC_BYTES) {
        const text = raw.toString('utf8').trim();
        return text.length > 0 ? text : null;
      }
      const truncated = raw.subarray(0, MAX_DOC_BYTES).toString('utf8').trim();
      return truncated.length > 0 ? `${truncated}\n\n…（文档过长，已截断）` : null;
    } catch {
      // Missing or unreadable optional doc file; try next candidate.
    }
  }
  return null;
}

async function readPackagePresentationMeta(dirPath: string | null): Promise<PackagePresentationMeta> {
  if (dirPath === null) {
    return {updatedAt: null, sizeBytes: null, readmeMarkdown: null, changelogMarkdown: null};
  }
  let totalBytes = 0;
  let latestMtimeMs = 0;
  let visited = 0;
  let measured = false;

  const walk = async (currentDir: string, depth: number): Promise<void> => {
    if (depth > MAX_META_DEPTH || visited >= MAX_META_FILES) return;
    let entries;
    try {entries = await readdir(currentDir, {withFileTypes: true});} catch {return;}
    for (const entry of entries) {
      if (visited >= MAX_META_FILES) break;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        visited++;
        try {
          const info = await stat(fullPath);
          measured = true;
          totalBytes += info.size;
          if (info.mtimeMs > latestMtimeMs) latestMtimeMs = info.mtimeMs;
        } catch {
          // Ignore single unreadable entry.
        }
      }
    }
  };

  const [, readmeMarkdown, changelogMarkdown] = await Promise.all([
    walk(dirPath, 0),
    readFirstExistingText(dirPath, ['README.md', 'readme.md']),
    readFirstExistingText(dirPath, ['CHANGELOG.md', 'changelog.md', 'changelog/README.md']),
  ]);

  const updatedAt = latestMtimeMs > 0 ? new Date(latestMtimeMs).toISOString().slice(0, 10) : null;
  return {
    updatedAt,
    sizeBytes: measured ? totalBytes : null,
    readmeMarkdown,
    changelogMarkdown,
  };
}

export async function managedPlugins(catalog: RuntimePluginCatalog): Promise<ManagedPluginListing> {
  const manager = catalog.manager(), guard = await store.registry(manager.root);
  try {
    let active: readonly RuntimePluginPackage[] = [], startupError: RuntimePluginError | null = null;
    try {active = (await catalog.startupListing()).packages;} catch (cause) {startupError = cause as RuntimePluginError;}
    const byId = new Map<string, RuntimePluginPackage>(), failures = new Map<string, RuntimePluginError>();
    const dirsById = new Map<string, string>();
    for (const [package_, snapshot] of await catalog.bundledPackages()) {
      const id = install.identity(package_);
      if (byId.has(id)) throw store.error('plugin_package_ambiguous', '配置目录中存在重复插件 ID，请先整理构建目录。');
      byId.set(id, package_);
      dirsById.set(id, snapshot.realDirectory);
    }
    const activeByKey = new Map<string, RuntimePluginPackage>();
    for (const package_ of active) activeByKey.set(package_.packageKey, package_);
    const toVerify: [string, store.Selection][] = [];
    for (const [id, row] of guard.state.plugins) {
      if (row.removed) {
        byId.delete(id);
        dirsById.delete(id);
        const running = active.find(package_ => (package_.manifest as Record<string, unknown>)?.id === id);
        if (running !== undefined) {
          byId.set(id, running);
          if (row.packageKey !== null) dirsById.set(id, join(manager.root, 'packages', row.packageKey));
        }
      } else if (row.packageKey !== null) {
        const verified = activeByKey.get(row.packageKey);
        if (verified !== undefined && install.identity(verified) === id) {
          byId.set(id, verified);
          dirsById.set(id, join(manager.root, 'packages', row.packageKey));
        } else {
          toVerify.push([id, row]);
        }
      }
    }
    await Promise.all(toVerify.map(async ([id, row]) => {
      const key = row.packageKey!;
      try {
        const [pkg, snapshot] = await manager.read(id, key);
        byId.set(id, pkg);
        dirsById.set(id, snapshot.realDirectory);
      } catch (cause) {
        failures.set(id, cause as RuntimePluginError);
        byId.set(id, {packageKey: key, manifest: row.manifest ?? {id, version: '未知'}});
      }
    }));
    const sortedEntries = [...byId].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const metas = await Promise.all(sortedEntries.map(([id]) => readPackagePresentationMeta(dirsById.get(id) ?? null)));
    const plugins: ManagedPluginRow[] = sortedEntries.map(([id, package_], index) => {
      const row = guard.state.plugins.get(id), enabled = row?.enabled ?? true;
      const diagnostic = failures.get(id) ?? (row === undefined || row.enabled ? startupError : null);
      const meta = metas[index]!;
      return {
        package: package_,
        enabled,
        removed: row?.removed ?? false,
        startupPackageKey: active.find(item => (item.manifest as Record<string, unknown>)?.id === id)?.packageKey ?? null,
        origin: row?.packageKey != null ? 'installed' : 'bundled',
        diagnostic: diagnostic?.toWire() ?? null,
        updatedAt: meta.updatedAt,
        sizeBytes: meta.sizeBytes,
        readmeMarkdown: meta.readmeMarkdown,
        changelogMarkdown: meta.changelogMarkdown,
      };
    });
    return {revision: guard.revision, plugins};
  } finally {await guard[Symbol.asyncDispose]();}
}
/** Places one verified package and its registry row under the caller's guard.
 * Each package keeps the original upgrade journal, so an interruption between
 * several packages recovers exactly like a single interrupted installation. */
async function commitStaged(catalog: RuntimePluginCatalog, staged: install.StagedPackage, guard: store.RegistryGuard, enableNew = false): Promise<void> {
  const manager = catalog.manager(), id = install.identity(staged.package_);
  if (!guard.state.plugins.has(id) && guard.state.plugins.size >= 128) throw store.error('runtime_plugin_catalog_limit', '本地安装记录已达到128项限制。');
  const packages = await store.directory(join(manager.root, 'packages')), target = join(packages, staged.package_.packageKey);
  let exists: boolean; try {await stat(target); exists = true;} catch (cause) {if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw files.io('插件目标定位', cause); exists = false;}
  const previous = guard.state.plugins.get(id);
  const enabled = previous !== undefined ? !previous.removed && previous.enabled && previous.packageKey === staged.package_.packageKey
    : enableNew || (await catalog.bundledPackages()).some(([package_]) => package_.packageKey === staged.package_.packageKey);
  let journal: store.UpgradeJournal | undefined;
  if (exists) await manager.read(id, staged.package_.packageKey);
  else {
    journal = store.journalFor(manager.root, randomUUID(), id, staged.package_.packageKey, staged.temporary, target, 'staged');
    await store.writeUpgradeJournal(manager.root, journal);
    store.interruptUpgradeForTests('staged');
    try {await rename(staged.snapshot.directory, target);} catch (cause) {throw files.io('插件安装提交', cause);}
    if (process.platform !== 'win32') {let directory: FileHandle | undefined; try {directory = await open(packages, 'r'); await directory.sync();} catch (cause) {throw files.io('插件目录落盘', cause);} finally {await directory?.close();}}
    await store.writeUpgradeJournal(manager.root, {...journal, phase: 'renamed'});
    store.interruptUpgradeForTests('renamed');
  }
  guard.state.plugins.set(id, {packageKey: staged.package_.packageKey, enabled, removed: false, manifest: structuredClone(staged.package_.manifest)});
  await guard.save();
  if (journal !== undefined) {
    await store.writeUpgradeJournal(manager.root, {...journal, phase: 'registry-committed'});
    store.interruptUpgradeForTests('registry-committed');
    await store.clearUpgradeJournal(manager.root);
  }
}
/** Places verified packages under one registry revision, in the given order.
 * `enableNew` starts packages without a record enabled: a dependency installed
 * for a plugin that is already enabled takes that plugin's selection. */
export async function installStagedPackages(catalog: RuntimePluginCatalog, packages_: readonly install.StagedPackage[], expectedRevision: string, enableNew = false): Promise<RuntimePluginPackage[]> {
  if (packages_.length === 0) return [];
  const guard = await store.registry(catalog.manager().root);
  try {
    guard.expect(expectedRevision);
    // The catalog limit refuses the whole set before the first package is placed.
    const fresh = new Set(packages_.map(staged => install.identity(staged.package_)).filter(id => !guard.state.plugins.has(id)));
    if (guard.state.plugins.size + fresh.size > 128) throw store.error('runtime_plugin_catalog_limit', '本地安装记录已达到128项限制。');
    // A market batch is all staged already; refuse the entire set before the
    // first package or registry row is committed.
    for (const staged of packages_) requireCoreCapabilities(staged.package_);
    for (const staged of packages_) await commitStaged(catalog, staged, guard, enableNew);
    return packages_.map(staged => staged.package_);
  } finally {await guard[Symbol.asyncDispose]();}
}
export async function installManagedPlugin(catalog: RuntimePluginCatalog, source: string, expectedRevision: string, accept?: (package_: RuntimePluginPackage) => void): Promise<RuntimePluginPackage> {
  const manager = catalog.manager(), staged = await install.stage(source, manager.root);
  try {
    accept?.(staged.package_);
    install.identity(staged.package_);
    const guard = await store.registry(manager.root);
    try {guard.expect(expectedRevision); requireCoreCapabilities(staged.package_); await commitStaged(catalog, staged, guard);}
    finally {await guard[Symbol.asyncDispose]();}
    return staged.package_;
  } finally {await staged[Symbol.asyncDispose]();}
}
/** Whether an installed or bundled plugin is selected for the next startup. */
export async function isSelected(catalog: RuntimePluginCatalog, id: string): Promise<boolean> {
  const guard = await store.registry(catalog.manager().root);
  try {
    const row = guard.state.plugins.get(id);
    return row !== undefined ? !row.removed && row.enabled : (await catalog.bundledPackages()).some(([package_]) => install.identity(package_) === id);
  } finally {await guard[Symbol.asyncDispose]();}
}
/** Enables a plugin together with the installed plugins it cannot start
 * without. One registry revision covers the whole set, so a restart never
 * finds the target enabled while a dependency it needs is still disabled. */
export async function enableManagedPlugin(catalog: RuntimePluginCatalog, id: string, expectedRevision: string): Promise<void> {
  const manager = catalog.manager(); if (!store.validId(id)) throw store.error('plugin_identity_invalid', '插件 ID 无效。');
  const bundled = new Map<string, JsonValue>();
  for (const [package_] of await catalog.bundledPackages()) bundled.set(install.identity(package_), package_.manifest);
  const guard = await store.registry(manager.root);
  try {
    guard.expect(expectedRevision); const previous = guard.state.plugins.get(id);
    if (previous !== undefined) {if (previous.removed) throw store.error('plugin_not_installed', '插件已安排卸载，请刷新列表。');}
    else if (!bundled.has(id)) throw store.error('plugin_not_installed', '插件尚未安装。');
    guard.state.plugins.set(id, {packageKey: previous?.packageKey ?? null, enabled: true, removed: false, manifest: previous?.manifest ?? null});
    // A dependency that is absent or scheduled for removal is left as it is;
    // Settings names it before this write.
    const visited = new Set<string>([id]);
    const enable = (manifest: JsonValue | null | undefined): void => {
      for (const requirement of requiredRequirements(manifest)) {
        const target = requirement.kind === 'plugin' ? requirement.id : requirement.provider;
        if (visited.has(target)) continue;
        visited.add(target);
        const row = guard.state.plugins.get(target);
        if (row !== undefined && !row.removed && !row.enabled) guard.state.plugins.set(target, {...row, enabled: true});
        enable(row?.manifest ?? bundled.get(target));
      }
    };
    enable(previous?.manifest ?? bundled.get(id));
    await guard.save();
  } finally {await guard[Symbol.asyncDispose]();}
}
export async function setManagedPlugin(catalog: RuntimePluginCatalog, id: string, enabled: boolean, removed: boolean, expectedRevision: string): Promise<void> {
  const manager = catalog.manager(); if (!store.validId(id)) throw store.error('plugin_identity_invalid', '插件 ID 无效。');
  const guard = await store.registry(manager.root);
  try {
    guard.expect(expectedRevision); const previous = guard.state.plugins.get(id); let packageKey: string | null;
    if (previous !== undefined) {if (previous.removed) throw store.error('plugin_not_installed', '插件已安排卸载，请刷新列表。'); packageKey = previous.packageKey;}
    else {if (!(await catalog.bundledPackages()).some(([package_]) => install.identity(package_) === id)) throw store.error('plugin_not_installed', '插件尚未安装。'); packageKey = null;}
    guard.state.plugins.set(id, {packageKey, enabled: enabled && !removed, removed, manifest: previous?.manifest ?? null}); await guard.save();
  } finally {await guard[Symbol.asyncDispose]();}
}

/** Exports an installed or bundled plugin snapshot as a portable `.rax` ZIP archive. */
export async function exportManagedPlugin(catalog: RuntimePluginCatalog, id: string, destination: string): Promise<ExportedPluginPackage> {
  const manager = catalog.manager();
  if (!store.validId(id)) throw store.error('plugin_identity_invalid', '插件 ID 无效。');
  const targetPath = destination.trim();
  if (targetPath.length === 0) throw store.error('plugin_export_destination_invalid', '请指定有效的插件包导出路径。');
  const resolvedDestination = resolve(targetPath);

  let snapshotFiles: readonly (readonly [string, string])[] | undefined;
  const guard = await store.registry(manager.root);
  try {
    const row = guard.state.plugins.get(id);
    if (row !== undefined && !row.removed && row.packageKey !== null) {
      const [, snapshot] = await manager.read(id, row.packageKey);
      snapshotFiles = [...snapshot.files.entries()].map(([relative, file]) => [relative, file.realPath] as const);
    } else if (row === undefined || !row.removed) {
      const bundled = (await catalog.bundledPackages()).find(([pkg]) => install.identity(pkg) === id);
      if (bundled !== undefined) {
        snapshotFiles = [...bundled[1].files.entries()].map(([relative, file]) => [relative, file.realPath] as const);
      }
    }
  } finally {await guard[Symbol.asyncDispose]();}

  if (snapshotFiles === undefined || snapshotFiles.length === 0) {
    throw store.error('plugin_not_installed', `未找到插件 ${id} 的本地文件，无法导出。`);
  }

  const orderedFiles = [...snapshotFiles].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const parentDir = dirname(resolvedDestination);
  await mkdir(parentDir, {recursive: true});
  const tempPath = join(parentDir, `.ra-export-${randomUUID()}.tmp`);

  try {
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const zip = new ZipFile();
      const output = createWriteStream(tempPath);
      output.once('error', rejectWrite);
      zip.outputStream.once('error', rejectWrite);
      output.once('close', () => resolveWrite());
      zip.outputStream.pipe(output);
      for (const [relativePath, realPath] of orderedFiles) {
        zip.addFile(realPath, relativePath);
      }
      zip.end();
    });
    await rename(tempPath, resolvedDestination);
    const info = await stat(resolvedDestination);
    return {destination: resolvedDestination, bytes: info.size};
  } catch (cause) {
    await unlink(tempPath).catch(() => {});
    if (cause instanceof RuntimePluginError) throw cause;
    throw files.io('导出插件包', cause);
  }
}
