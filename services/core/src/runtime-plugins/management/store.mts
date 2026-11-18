// Original core/runtime_plugins/management/store.rs, Workbench c54f796.
import {constants} from 'node:fs';
import {open, mkdir, lstat, stat, opendir, rename, unlink, rm, type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {lockDescriptor} from '../../runtime/file-lock.mts';
import {RuntimePluginError} from '../index.mts';
import * as files from '../files.mts';
import {RegistrySerde, type Selection} from './store.wire.mts';
export type {Selection} from './store.wire.mts';
export interface Registry {formatVersion: number; plugins: Map<string, Selection>}
export const validKey = (key: string): boolean => /^[a-f0-9]{64}$/u.test(key);
export const validId = (id: string): boolean => id !== 'core' && /^[a-z][a-z0-9_-]{0,127}$/u.test(id);
export const error = (code: string, message: string): RuntimePluginError => RuntimePluginError.new(code, message);
export const cloneRegistry = (value: Registry): Registry => ({formatVersion: value.formatVersion, plugins: new Map(value.plugins)});
export async function directory(path: string): Promise<string> {
  try {await mkdir(path, {recursive: true});} catch (cause) {throw files.io('管理目录创建', cause);}
  let metadata; try {metadata = await lstat(path);} catch (cause) {throw files.io('管理目录读取', cause);}
  if (metadata.isSymbolicLink()) throw files.unsupported();
  return files.controlledRoot(path);
}
async function lockFile(path: string): Promise<FileHandle> {
  let file: FileHandle;
  try {file = await open(path, constants.O_RDWR | constants.O_CREAT | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW), 0o600);} catch (cause) {throw files.io('管理锁打开', cause);}
  try {if (!(await file.stat()).isFile()) throw files.unsupported(); return file;} catch (cause) {await file.close(); throw cause instanceof RuntimePluginError ? cause : files.io('管理锁检查', cause);}
}
function lock(file: FileHandle, mode: 'ex' | 'sh' | 'exnb'): Promise<void> {
  return lockDescriptor(file.fd, mode === 'sh' ? 'shared' : 'exclusive', mode === 'exnb');
}
async function exists(path: string): Promise<boolean> {
  try {await stat(path); return true;} catch (cause) {if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false; throw files.io('安装记录定位', cause);}
}
export class RegistryGuard implements AsyncDisposable {
  constructor(readonly state: Registry, readonly revision: string, private readonly root: string, private readonly lock: FileHandle) {}
  expect(revision: string): void {
    if (revision !== this.revision) throw error('plugin_registry_conflict', '插件配置已被其他窗口或应用实例修改，请刷新后重试。');
  }
  async save(): Promise<void> {
    let bytes: Uint8Array;
    try {bytes = RegistrySerde.encode({formatVersion: this.state.formatVersion, plugins: Object.fromEntries([...this.state.plugins].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))))});}
    catch (cause) {throw error('plugin_registry_write_failed', String(cause));}
    if (bytes.length > 1024 * 1024 || this.state.plugins.size > 128) throw error('plugin_registry_limit', '插件安装记录超过128项或1 MiB限制，本次更改未提交。');
    const temporary = join(this.root, `.registry-${randomUUID()}`); let file: FileHandle | undefined;
    try {
      try {file = await open(temporary, 'wx', 0o600);} catch (cause) {throw files.io('安装记录暂存', cause);}
      try {await file.writeFile(bytes);} catch (cause) {throw files.io('安装记录写入', cause);}
      // Node FileHandle has no user-space buffered writer; sync is the original sync_all boundary.
      try {await file.sync();} catch (cause) {throw files.io('安装记录落盘', cause);}
      try {await rename(temporary, join(this.root, 'registry.json'));} catch (cause) {throw files.io('安装记录提交', cause);}
      if (process.platform !== 'win32') {
        let parent: FileHandle | undefined;
        try {parent = await open(this.root, 'r'); await parent.sync();} catch (cause) {throw files.io('安装目录落盘', cause);} finally {await parent?.close();}
      }
    } finally {await file?.close(); await unlink(temporary).catch(() => {});}
  }
  [Symbol.asyncDispose](): Promise<void> {return this.lock.close();}
}
export async function registry(root: string): Promise<RegistryGuard> {
  root = await directory(root); const held = await lockFile(join(root, 'registry.lock'));
  try {
    try {await lock(held, 'ex');} catch (cause) {throw files.io('管理锁获取', cause);}
    const present = await exists(join(root, 'registry.json'));
    const bytes = present ? (await files.read(root, root, 'registry.json'))[1] : new Uint8Array();
    if (bytes.length > 1024 * 1024) throw error('plugin_registry_invalid', '插件安装记录超过大小限制。');
    let state: Registry;
    if (!present) state = {formatVersion: 1, plugins: new Map()};
    else {
      try {const decoded = RegistrySerde.decode(bytes); state = {formatVersion: decoded.formatVersion, plugins: new Map(Object.entries(decoded.plugins))};}
      catch {throw error('plugin_registry_invalid', '插件安装记录无效，原文件已保留。');}
    }
    if (state.formatVersion !== 1 || state.plugins.size > 128 || [...state.plugins].some(([id, row]) => !validId(id) || row.packageKey !== null && !validKey(row.packageKey))) throw error('plugin_registry_invalid', '插件安装记录的版本、身份或数量无效。');
    return new RegistryGuard(state, files.digest(bytes), root, held);
  } catch (cause) {await held.close(); throw cause;}
}
export async function lease(root: string, key: string): Promise<FileHandle> {
  const leases = await directory(join(root, 'leases')), file = await lockFile(join(leases, key));
  try {await lock(file, 'sh'); return file;} catch (cause) {await file.close(); throw files.io('插件使用锁获取', cause);}
}
/** Running processes retain a shared lease until their owned manager is disposed. */
export async function collect(root: string, state: Registry): Promise<void> {
  const packages = await directory(join(root, 'packages')), leases = await directory(join(root, 'leases'));
  let entries; try {entries = await opendir(packages);} catch (cause) {throw files.io('旧包枚举', cause);}
  try {
    for await (const entry of entries) {
      const key = entry.name;
      if (!validKey(key) || [...state.plugins.values()].some(row => !row.removed && row.packageKey === key)) continue;
      const held = await lockFile(join(leases, key));
      try {
        try {await lock(held, 'exnb');} catch {continue;}
        await files.directory(join(packages, key), packages);
        try {await rm(join(packages, key), {recursive: true});} catch (cause) {throw files.io('已卸载包回收', cause);}
      } finally {await held.close();}
    }
  } catch (cause) {throw cause instanceof RuntimePluginError ? cause : files.io('旧包读取', cause);}
}
