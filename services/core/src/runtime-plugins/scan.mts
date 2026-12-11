// Original core/runtime_plugins/scan.rs, Workbench c54f796.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {bufferDirectory} from '../runtime/buffer-directory.mts';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginError, type RuntimePluginPackage, type PackageSnapshot, type Discovered} from './index.mts';
import * as files from './files.mts';
const MAX_PACKAGE_ENTRIES = 4096, MAX_PACKAGE_BYTES = 256n * 1024n * 1024n, MAX_DIRECTORY_DEPTH = 32, MAX_MANIFEST_BYTES = 1024 * 1024, MAX_PACKAGE_DIRECTORIES = 64, READ_CONCURRENCY = 16;
function field(value: JsonValue, name: string): JsonValue | undefined {return isJsonObject(value) ? value[name] : undefined;}
export async function discover(root: string): Promise<Discovered> {
  const controlledRoot = await files.controlledRoot(root), entries: {name: Buffer; directory: string}[] = [];
  try {
    for await (const entry of bufferDirectory(root)) {
      if (entry.isSymbolicLink()) throw files.unsupported(); if (!entry.isDirectory()) continue;
      if (entries.length >= MAX_PACKAGE_DIRECTORIES) throw RuntimePluginError.new('runtime_plugin_catalog_limit', '受控目录最多包含64个插件包目录；本次发现未接纳，已有快照保留。');
      entries.push({name: entry.name, directory: path.join(root, new TextDecoder().decode(entry.name))});
    }
  } catch (cause) {if (cause instanceof RuntimePluginError) throw cause; throw files.io('目录枚举', cause);}
  entries.sort((a, b) => Buffer.compare(a.name, b.name)); const output: [RuntimePluginPackage, PackageSnapshot][] = [];
  for (const entry of entries) {try {output.push(await readPackage(entry.directory, controlledRoot, root));} catch (cause) {if (cause instanceof RuntimePluginError) cause.message = `插件包「${new TextDecoder().decode(entry.name)}」：${cause.message}`; throw cause;}}
  return output;
}
export async function readPackage(directory: string, controlledRoot: string, configuredRoot = controlledRoot): Promise<[RuntimePluginPackage, PackageSnapshot]> {
  const realDirectory = await files.directory(directory, controlledRoot), [, manifestBytes] = await files.read(directory, realDirectory, 'manifest.json');
  if (manifestBytes.length > MAX_MANIFEST_BYTES) throw RuntimePluginError.new('runtime_plugin_manifest_invalid', '插件包manifest超过1 MiB限制。');
  let manifest: JsonValue; try {manifest = decodeJsonValue(manifestBytes);} catch (cause) {throw RuntimePluginError.new('runtime_plugin_manifest_invalid', `插件包manifest不是有效JSON：${String(cause)}`);}
  const snapshot: PackageSnapshot = {configuredRoot, controlledRoot, directory, realDirectory, files: new Map()};
  await collect(snapshot, '', 0, {total: 0n, remaining: MAX_PACKAGE_ENTRIES});
  if (snapshot.files.get('manifest.json')?.sha256 !== files.digest(manifestBytes)) throw files.changed('manifest.json');
  const entry = field(manifest, 'entry'), formatVersion = field(manifest, 'formatVersion'), native = field(manifest, 'native');
  const backend = field(manifest, 'backend');
  if (typeof entry === 'string') declaredResource(snapshot, entry);
  else if (!((formatVersion === 2n || formatVersion === 3n) && native !== undefined) && !(formatVersion === 3n && backend !== undefined))
    throw RuntimePluginError.new('runtime_plugin_entry_missing', '插件包manifest缺少构建入口路径。');
  if (formatVersion === 3n) {
    declaredDataResources(snapshot, backend, field(manifest, 'data'));
    // A declared Agent MCP server is a package resource like the backend entry.
    const agent = field(manifest, 'agent');
    if (isJsonObject(agent)) {
      const mcp = agent.mcp;
      if (mcp !== undefined) {
        if (!isJsonObject(mcp)) throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件包 agent.mcp 声明必须是对象。');
        const entry = mcp.entry;
        if (typeof entry !== 'string') throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件包 agent.mcp.entry 必须是资源路径。');
        declaredResource(snapshot, entry);
      }
    }
  }
  if ((formatVersion === 2n || formatVersion === 3n) && native !== undefined) {const entry = field(native, 'entry'); if (typeof entry !== 'string') throw RuntimePluginError.new('runtime_plugin_entry_missing', '原生插件缺少构建入口路径。'); declaredResource(snapshot, entry);}
  const styles = field(manifest, 'styles');
  if (styles !== undefined) {
    if (!Array.isArray(styles)) throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件包styles必须是资源路径数组。');
    for (const style of styles) {if (typeof style !== 'string') throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件样式必须使用资源路径。'); declaredResource(snapshot, style);}
  }
  return [{packageKey: computePackageKey(snapshot.files), manifest}, snapshot];
}
/** Paths a version 3 package declares for its backend and data. Their bytes
 * are checked against the declared digests before use. */
function declaredDataResources(snapshot: PackageSnapshot, backend: JsonValue | undefined, data: JsonValue | undefined): void {
  const path = (value: JsonValue | undefined): void => {
    if (typeof value !== 'string') throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件数据资源必须使用资源路径。');
    declaredResource(snapshot, value);
  };
  if (backend !== undefined) path(field(backend, 'entry'));
  const bundle = field(data ?? null, 'statementsBundle');
  if (bundle !== undefined) {
    if (!isJsonObject(bundle)) throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件数据 statementsBundle 声明必须是对象。');
    path(field(bundle, 'path'));
  }
  const migrations = field(data ?? null, 'migrations');
  if (migrations !== undefined) {
    if (!Array.isArray(migrations)) throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件数据声明必须是数组。');
    for (const item of migrations) path(field(item, 'path'));
  }
  const statements = field(data ?? null, 'statements');
  if (statements !== undefined) {
    if (!Array.isArray(statements)) throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件数据声明必须是数组。');
    for (const item of statements) {
      const itemPath = field(item, 'path');
      if (bundle === undefined || itemPath !== undefined) path(itemPath);
    }
  }
}
function declaredResource(snapshot: PackageSnapshot, relative: string): void {files.relativePath(relative); if (!snapshot.files.has(relative)) throw RuntimePluginError.new('runtime_plugin_resource_missing', '插件包声明的构建资源不存在或不是常规文件。').resource(relative);}
async function collect(snapshot: PackageSnapshot, relative: string, depth: number, budget: {total: bigint; remaining: number}): Promise<void> {
  if (depth > MAX_DIRECTORY_DEPTH) throw limit();
  const subdirectories: string[] = [], regularFiles: string[] = [];
  try {
    for await (const entry of bufferDirectory(path.join(snapshot.directory, relative))) {
      if (--budget.remaining < 0) throw limit(); let name: string;
      try {name = new TextDecoder('utf-8', {fatal: true}).decode(entry.name);} catch {throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件包资源名必须是UTF-8路径。');}
      const child = relative === '' ? name : `${relative}/${name}`; files.relativePath(child);
      if (entry.isSymbolicLink()) throw files.unsupported().resource(child);
      if (entry.isDirectory()) subdirectories.push(child);
      else if (entry.isFile()) regularFiles.push(child);
      else throw files.unsupported().resource(child);
    }
    for (let index = 0; index < regularFiles.length; index += READ_CONCURRENCY) {
      const batch = regularFiles.slice(index, index + READ_CONCURRENCY);
      const readBatch = await Promise.all(batch.map(async child => {
        const [realPath, bytes] = await files.read(snapshot.directory, snapshot.realDirectory, child);
        return {child, realPath, length: BigInt(bytes.length), sha256: files.digest(bytes)};
      }));
      for (const item of readBatch) {
        budget.total += item.length;
        if (budget.total > MAX_PACKAGE_BYTES) throw limit();
        snapshot.files.set(item.child, {realPath: item.realPath, sha256: item.sha256});
      }
    }
    for (const child of subdirectories) await collect(snapshot, child, depth + 1, budget);
  } catch (cause) {if (cause instanceof RuntimePluginError) throw cause; throw files.io('资源目录枚举', cause);}
}
/** Computes the canonical Merkle-like SHA-256 identity of a plugin package from
 * every file's relative path and SHA-256 digest. Shared by full scanning and
 * persistent startup-index validation as a single source of truth. */
export function computePackageKey(packageFiles: ReadonlyMap<string, {readonly sha256: string}>): string {
  const key = createHash('sha256').update('research-assistant-runtime-package-v1\0');
  for (const [name, file] of [...packageFiles].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const bytes = Buffer.from(name), length = Buffer.alloc(8); length.writeBigUInt64BE(BigInt(bytes.length));
    key.update(length).update(bytes).update(Buffer.from(file.sha256, 'hex'));
  }
  return key.digest('hex');
}
function limit(): RuntimePluginError {return RuntimePluginError.new('runtime_plugin_package_limit', '插件包超过4096个资源条目、256 MiB总量或32层目录限制。');}
