// Original core/runtime_plugins/management/store.rs, Workbench c54f796.
import {constants} from 'node:fs';
import {open, mkdir, lstat, stat, opendir, rename, unlink, rm, readFile, type FileHandle} from 'node:fs/promises';
import {join, relative, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {lockDescriptor} from '../../runtime/file-lock.mts';
import {RuntimePluginError} from '../index.mts';
import * as files from '../files.mts';
import {RegistrySerde, type Selection} from './store.wire.mts';
export type {Selection} from './store.wire.mts';
export interface Registry {formatVersion: number; plugins: Map<string, Selection>}
export type UpgradePhase = 'staged' | 'renamed' | 'registry-committed';
export interface UpgradeJournal {
  readonly formatVersion: 1;
  readonly operationId: string;
  readonly pluginId: string;
  readonly packageKey: string;
  readonly temporary: string;
  readonly target: string;
  readonly phase: UpgradePhase;
}
const UPGRADE_JOURNAL = 'upgrade-journal.json';
let interruptionHook: ((phase: UpgradePhase) => void) | undefined;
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
function journalError(message: string): RuntimePluginError {return error('plugin_upgrade_journal_invalid', message);}
function relativeLocation(root: string, value: string, area: 'staging' | 'packages'): string {
  const rootPath = resolve(root), candidate = resolve(value), areaPath = resolve(rootPath, area), valueRelative = relative(rootPath, candidate);
  if (valueRelative === '' || valueRelative === '..' || valueRelative.startsWith('..' + sep) || resolve(candidate) !== candidate
    || !candidate.startsWith(areaPath + sep)) throw journalError('插件升级恢复日志中的路径不在受控目录内。');
  return valueRelative.split(sep).join('/');
}
function absoluteLocation(root: string, value: string, area: 'staging' | 'packages'): string {
  if (value.length === 0 || value.startsWith('/') || value.split('/').some(part => part === '' || part === '.' || part === '..' || part.includes('\\'))) throw journalError('插件升级恢复日志中的路径无效。');
  const candidate = resolve(root, value), areaPath = resolve(root, area);
  if (!candidate.startsWith(areaPath + sep)) throw journalError('插件升级恢复日志中的路径不在受控目录内。');
  return candidate;
}
function validateJournal(root: string, value: unknown): UpgradeJournal {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw journalError('插件升级恢复日志不是对象。');
  const record = value as Record<string, unknown>, phase = record.phase;
  if (record.formatVersion !== 1 || typeof record.operationId !== 'string' || record.operationId.length < 1 || record.operationId.length > 128
    || typeof record.pluginId !== 'string' || !validId(record.pluginId) || typeof record.packageKey !== 'string' || !validKey(record.packageKey)
    || typeof record.temporary !== 'string' || typeof record.target !== 'string'
    || (phase !== 'staged' && phase !== 'renamed' && phase !== 'registry-committed')) throw journalError('插件升级恢复日志字段无效。');
  const temporary = absoluteLocation(root, record.temporary, 'staging'), target = absoluteLocation(root, record.target, 'packages');
  if (target !== resolve(root, 'packages', record.packageKey)) throw journalError('插件升级恢复日志的目标包身份不匹配。');
  return {formatVersion: 1, operationId: record.operationId, pluginId: record.pluginId, packageKey: record.packageKey,
    temporary: relativeLocation(root, temporary, 'staging'), target: relativeLocation(root, target, 'packages'), phase};
}
async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  let directory: FileHandle | undefined;
  try {directory = await open(path, 'r'); await directory.sync();} finally {await directory?.close();}
}
export function setUpgradeInterruptionHookForTests(hook: ((phase: UpgradePhase) => void) | undefined): () => void {
  const previous = interruptionHook; interruptionHook = hook; return () => {if (interruptionHook === hook) interruptionHook = previous;};
}
export function interruptUpgradeForTests(phase: UpgradePhase): void {interruptionHook?.(phase);}
export function journalFor(root: string, operationId: string, pluginId: string, packageKey: string, temporary: string, target: string, phase: UpgradePhase): UpgradeJournal {
  if (!validId(pluginId) || !validKey(packageKey)) throw journalError('插件升级恢复日志身份无效。');
  return {formatVersion: 1, operationId, pluginId, packageKey,
    temporary: relativeLocation(root, temporary, 'staging'), target: relativeLocation(root, target, 'packages'), phase};
}
export async function writeUpgradeJournal(root: string, journal: UpgradeJournal): Promise<void> {
  const validated = validateJournal(root, journal), destination = join(root, UPGRADE_JOURNAL), temporary = join(root, `.upgrade-${randomUUID()}`);
  const bytes = Buffer.from(JSON.stringify(validated) + '\n'); let file: FileHandle | undefined;
  try {
    try {file = await open(temporary, 'wx', 0o600); await file.writeFile(bytes); await file.sync();}
    catch (cause) {throw files.io('插件升级恢复日志暂存', cause);}
    try {await rename(temporary, destination); await syncDirectory(root);}
    catch (cause) {throw files.io('插件升级恢复日志提交', cause);}
  } finally {await file?.close(); await unlink(temporary).catch(() => {});}
}
export async function clearUpgradeJournal(root: string): Promise<void> {
  try {await unlink(join(root, UPGRADE_JOURNAL)); await syncDirectory(root);} catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw files.io('插件升级恢复日志清理', cause);
  }
}
async function readUpgradeJournal(root: string): Promise<UpgradeJournal | undefined> {
  let bytes: Buffer;
  try {bytes = await readFile(join(root, UPGRADE_JOURNAL));}
  catch (cause) {if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw files.io('插件升级恢复日志读取', cause);}
  let value: unknown; try {value = JSON.parse(bytes.toString('utf8'));} catch {throw journalError('插件升级恢复日志不是有效 JSON。');}
  return validateJournal(root, value);
}
/** Completes or rolls back the last upgrade before a registry lock is released. */
export async function recoverUpgrade(root: string, state: Registry): Promise<void> {
  const journal = await readUpgradeJournal(root); if (journal === undefined) return;
  const target = absoluteLocation(root, journal.target, 'packages'), temporary = absoluteLocation(root, journal.temporary, 'staging');
  const selected = state.plugins.get(journal.pluginId), committed = selected?.packageKey === journal.packageKey && selected.removed === false;
  if (!committed) await rm(target, {recursive: true, force: true});
  await rm(temporary, {recursive: true, force: true});
  if (committed && !(await exists(target))) throw error('plugin_upgrade_recovery_failed', '插件升级注册表已提交，但新包目录缺失。');
  await clearUpgradeJournal(root);
}
export class RegistryGuard implements AsyncDisposable {
  constructor(readonly state: Registry, readonly revision: string, readonly root: string, private readonly lock: FileHandle) {}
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
      await unlink(join(this.root, 'startup-index.json')).catch(() => {});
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
    await recoverUpgrade(root, state);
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
        try {await rm(join(root, 'backend-cache', key), {recursive: true, force: true});} catch { /* best-effort cache cleanup */ }
      } finally {await held.close();}
    }
  } catch (cause) {throw cause instanceof RuntimePluginError ? cause : files.io('旧包读取', cause);}
}
