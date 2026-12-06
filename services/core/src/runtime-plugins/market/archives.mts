import {createHash} from 'node:crypto';
import {lstat, open, readdir, realpath} from 'node:fs/promises';
import path from 'node:path';
import * as yauzl from 'yauzl';

/** Reads a plugin market directory: `<plugin-id>/<version>.rax`. Core and the
 * release service share this module, so it has no Core imports and only
 * erasable types. */
export const MARKET_FORMAT_VERSION = 1;
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_PLUGINS = 64, MAX_VERSIONS = 64, MAX_ENTRIES = 4096, MAX_PACKAGE_BYTES = 256 * 1024 * 1024, MAX_SIDECAR_BYTES = 2 * 1024 * 1024;
const PLUGIN_ID = /^[a-z][a-z0-9_-]{0,127}$/u;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const SHA256_HEX = /^[a-f0-9]{64}$/u;

export interface MarketVersion {
  readonly version: string;
  /** Relative to the market root, always `<id>/<version>.rax`. */
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  /** Identity of the unpacked content, equal to the installed package's key. */
  readonly packageKey: string;
  readonly manifest: unknown;
}
export interface MarketPlugin {
  readonly id: string;
  /** Newest first. */
  readonly versions: readonly MarketVersion[];
}
/** An entry that cannot be offered. The others stay available. */
export interface MarketIssue {
  readonly file: string;
  readonly code: string;
  readonly message: string;
}
export interface MarketIndex {
  readonly formatVersion: typeof MARKET_FORMAT_VERSION;
  readonly plugins: readonly MarketPlugin[];
  readonly issues: readonly MarketIssue[];
}
export function marketError(code: string, message: string): Error & {readonly code: string} {
  return Object.assign(new Error(message), {code});
}
function codeOf(cause: unknown): string {
  return typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string' ? cause.code : 'plugin_archive_invalid';
}
export const validMarketId = (value: unknown): value is string => typeof value === 'string' && value !== 'core' && PLUGIN_ID.test(value);
export const validMarketVersion = (value: unknown): value is string => typeof value === 'string' && value.length <= 128 && VERSION.test(value);
export const marketFile = (id: string, version: string): string => `${id}/${version}.rax`;

/** SemVer precedence, without build metadata. */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => {
    const dash = value.indexOf('-');
    return {core: (dash < 0 ? value : value.slice(0, dash)).split('.').map(BigInt), pre: dash < 0 ? [] : value.slice(dash + 1).split('.')};
  };
  const a = parse(left), b = parse(right);
  for (let index = 0; index < 3; index++) {
    const x = a.core[index] ?? 0n, y = b.core[index] ?? 0n;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (a.pre.length === 0 || b.pre.length === 0) return a.pre.length === b.pre.length ? 0 : a.pre.length === 0 ? 1 : -1;
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index++) {
    const x = a.pre[index], y = b.pre[index];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const nx = /^\d+$/u.test(x), ny = /^\d+$/u.test(y);
    if (nx && ny) return BigInt(x) < BigInt(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** The content identity Core gives an unpacked package directory. */
export function packageKey(files: ReadonlyMap<string, Uint8Array>): string {
  const key = createHash('sha256').update('research-assistant-runtime-package-v1\0');
  for (const [name, bytes] of [...files].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const encoded = Buffer.from(name), length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(encoded.length));
    key.update(length).update(encoded).update(createHash('sha256').update(bytes).digest());
  }
  return key.digest('hex');
}

async function unpack(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const invalid = (cause: unknown) => marketError('plugin_archive_invalid', `插件包无效：${cause instanceof Error ? cause.message : String(cause)}`);
  const archive = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.fromBuffer(Buffer.from(bytes), {lazyEntries: true, autoClose: false}, (cause, zip) => cause || !zip ? reject(invalid(cause)) : resolve(zip)));
  const files = new Map<string, Uint8Array>();
  let total = 0;
  try {
    if (archive.entryCount > MAX_ENTRIES) throw marketError('runtime_plugin_package_limit', '插件包条目过多。');
    for (let index = 0; index < archive.entryCount; index++) {
      const entry = await new Promise<yauzl.Entry>((resolve, reject) => {
        const failed = (cause: Error) => {archive.off('entry', found); reject(invalid(cause));};
        const found = (value: yauzl.Entry) => {archive.off('error', failed); resolve(value);};
        archive.once('error', failed); archive.once('entry', found); archive.readEntry();
      });
      if (entry.fileName.endsWith('/')) continue;
      total += entry.uncompressedSize;
      if (entry.uncompressedSize > MAX_ARCHIVE_BYTES || total > MAX_PACKAGE_BYTES) throw marketError('runtime_plugin_package_limit', '插件包超过大小限制。');
      if (files.has(entry.fileName)) throw invalid(`重复条目 ${entry.fileName}`);
      const chunks: Buffer[] = [];
      let length = 0;
      const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => archive.openReadStream(entry, (cause, value) => cause || !value ? reject(invalid(cause)) : resolve(value)));
      try {
        for await (const chunk of stream) {
          const buffer = Buffer.from(chunk as Uint8Array);
          length += buffer.length;
          if (length > MAX_ARCHIVE_BYTES) throw marketError('runtime_plugin_package_limit', '插件包超过大小限制。');
          chunks.push(buffer);
        }
      } catch (cause) {throw codeOf(cause) === 'runtime_plugin_package_limit' ? cause : invalid(cause);}
      files.set(entry.fileName, Buffer.concat(chunks, length));
    }
  } finally {archive.close();}
  return files;
}

/** Inspects one archive without writing or executing any of its content. */
export async function inspectArchive(bytes: Uint8Array, id: string, version: string): Promise<MarketVersion> {
  if (bytes.length > MAX_ARCHIVE_BYTES) throw marketError('runtime_plugin_package_limit', '插件包超过 64 MiB 限制。');
  const files = await unpack(bytes), source = files.get('manifest.json');
  if (!source) throw marketError('runtime_plugin_entry_missing', '插件包根目录缺少 manifest.json。');
  let manifest: unknown;
  try {manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(source));}
  catch {throw marketError('runtime_plugin_manifest_invalid', '插件包 manifest.json 不是有效 JSON。');}
  const declared = manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest as {id?: unknown; version?: unknown} : {};
  if (declared.id !== id || declared.version !== version) throw marketError('plugin_market_identity_mismatch',
    `文件位置与包声明不一致：位置为 ${id} ${version}，声明为 ${String(declared.id)} ${String(declared.version)}。`);
  return {version, file: marketFile(id, version), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), packageKey: packageKey(files), manifest};
}

/** A regular file below the real market root, read through one handle. */
export async function readMarketArchive(root: string, id: string, version: string): Promise<Uint8Array> {
  if (!validMarketId(id) || !validMarketVersion(version)) throw marketError('plugin_market_identity_invalid', '插件 ID 或版本无效。');
  const base = await realpath(root), file = path.join(base, id, `${version}.rax`);
  for (const target of [path.join(base, id), file]) if ((await lstat(target)).isSymbolicLink()) throw marketError('runtime_plugin_resource_unsupported', '插件市场不接受符号链接。');
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw marketError('runtime_plugin_resource_unsupported', '插件包不是常规文件。');
    if (info.size > MAX_ARCHIVE_BYTES) throw marketError('runtime_plugin_package_limit', '插件包超过 64 MiB 限制。');
    const bytes = await handle.readFile();
    if (bytes.length > MAX_ARCHIVE_BYTES) throw marketError('runtime_plugin_package_limit', '插件包超过 64 MiB 限制。');
    return bytes;
  } finally {await handle.close();}
}

/** Reads a sibling `<id>/<version>.rax.json` sidecar if present and matching
 * the verified archive bytes, avoiding ZIP decompression on every market scan. */
async function readVerifiedSidecar(root: string, id: string, version: string, archiveBytes: Uint8Array): Promise<MarketVersion | undefined> {
  const base = await realpath(root), file = path.join(base, id, `${version}.rax.json`);
  try {
    if ((await lstat(file)).isSymbolicLink()) return undefined;
    const handle = await open(file, 'r');
    let raw: Buffer;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size <= 0 || info.size > MAX_SIDECAR_BYTES) return undefined;
      raw = await handle.readFile();
    } finally {await handle.close();}
    const parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw)) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const row = parsed as Record<string, unknown>;
    if (row.formatVersion !== MARKET_FORMAT_VERSION || row.version !== version || row.file !== marketFile(id, version)
      || row.bytes !== archiveBytes.length || typeof row.sha256 !== 'string' || !SHA256_HEX.test(row.sha256)
      || typeof row.packageKey !== 'string' || !SHA256_HEX.test(row.packageKey)) return undefined;
    const manifest = row.manifest;
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return undefined;
    const declared = manifest as {id?: unknown; version?: unknown};
    if (declared.id !== id || declared.version !== version) return undefined;
    if (createHash('sha256').update(archiveBytes).digest('hex') !== row.sha256) return undefined;
    return {version, file: row.file, bytes: row.bytes, sha256: row.sha256, packageKey: row.packageKey, manifest};
  } catch {return undefined;}
}

/** A missing directory is an empty market. Unrelated files are ignored. */
export async function scanMarket(root: string): Promise<MarketIndex> {
  let entries;
  try {entries = await readdir(root, {withFileTypes: true});}
  catch (cause) {
    if (codeOf(cause) === 'ENOENT') return {formatVersion: MARKET_FORMAT_VERSION, plugins: [], issues: []};
    throw marketError('plugin_market_unavailable', `插件市场目录无法读取（${codeOf(cause)}）。`);
  }
  const directories = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).sort((a, b) => a.name < b.name ? -1 : 1);
  if (directories.length > MAX_PLUGINS) throw marketError('plugin_market_limit', `插件市场最多包含 ${MAX_PLUGINS} 个插件。`);
  const scanned = await Promise.all(directories.map(async ({name: id}) => {
    const names = (await readdir(path.join(root, id), {withFileTypes: true})).filter(entry => entry.name.endsWith('.rax') && !entry.name.startsWith('.'));
    if (names.length === 0) return {plugin: undefined as MarketPlugin | undefined, issues: [] as MarketIssue[]};
    if (!validMarketId(id)) return {plugin: undefined, issues: [{file: id, code: 'plugin_market_identity_invalid', message: '目录名不是有效的插件 ID。'}]};
    if (names.length > MAX_VERSIONS) return {plugin: undefined, issues: [{file: id, code: 'plugin_market_limit', message: `每个插件最多 ${MAX_VERSIONS} 个版本。`}]};
    const results = await Promise.all(names.map(async entry => {
      const version = entry.name.slice(0, -'.rax'.length), file = `${id}/${entry.name}`;
      try {
        if (!validMarketVersion(version)) throw marketError('plugin_market_version_invalid', '文件名不是有效的版本号。');
        const bytes = await readMarketArchive(root, id, version);
        const fast = await readVerifiedSidecar(root, id, version, bytes);
        return {version: fast ?? await inspectArchive(bytes, id, version), issue: undefined as MarketIssue | undefined};
      } catch (cause) {
        return {version: undefined as MarketVersion | undefined,
          issue: {file, code: codeOf(cause), message: cause instanceof Error && !('errno' in cause) ? cause.message : '插件包无法读取。'}};
      }
    }));
    const versions = results.flatMap(r => r.version === undefined ? [] : [r.version]);
    const localIssues = results.flatMap(r => r.issue === undefined ? [] : [r.issue]);
    return {plugin: versions.length > 0 ? {id, versions: versions.sort((a, b) => compareVersions(b.version, a.version))} : undefined, issues: localIssues};
  }));
  const plugins = scanned.flatMap(item => item.plugin === undefined ? [] : [item.plugin]);
  const issues = scanned.flatMap(item => item.issues);
  return {formatVersion: MARKET_FORMAT_VERSION, plugins, issues};
}

/** Decodes a service response. Nothing beyond the declared fields is kept. */
export function decodeMarketIndex(value: unknown): MarketIndex {
  const invalid = (): never => {throw marketError('plugin_market_response_invalid', '插件市场返回了不兼容的清单。');};
  const record = (entry: unknown): Record<string, unknown> => entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : invalid();
  const text = (entry: unknown, maximum: number): string => typeof entry === 'string' && entry.length <= maximum ? entry : invalid();
  const digest = (entry: unknown): string => typeof entry === 'string' && /^[a-f0-9]{64}$/u.test(entry) ? entry : invalid();
  const raw = record(value);
  if (raw.formatVersion !== MARKET_FORMAT_VERSION || !Array.isArray(raw.plugins) || raw.plugins.length > MAX_PLUGINS
    || !Array.isArray(raw.issues) || raw.issues.length > MAX_PLUGINS * MAX_VERSIONS) return invalid();
  const seen = new Set<string>();
  return {formatVersion: MARKET_FORMAT_VERSION,
    plugins: raw.plugins.map((entry): MarketPlugin => {
      const {id, versions} = record(entry);
      if (!validMarketId(id) || seen.has(id) || !Array.isArray(versions) || versions.length === 0 || versions.length > MAX_VERSIONS) return invalid();
      seen.add(id);
      const decoded = versions.map((item): MarketVersion => {
        const row = record(item), version = row.version;
        if (!validMarketVersion(version) || row.file !== marketFile(id, version) || typeof row.bytes !== 'number' || !Number.isSafeInteger(row.bytes)
          || row.bytes <= 0 || row.bytes > MAX_ARCHIVE_BYTES) return invalid();
        const manifest = record(row.manifest);
        if (manifest.id !== id || manifest.version !== version) return invalid();
        return {version, file: row.file, bytes: row.bytes, sha256: digest(row.sha256), packageKey: digest(row.packageKey), manifest};
      });
      if (new Set(decoded.map(item => item.version)).size !== decoded.length) return invalid();
      return {id, versions: decoded.sort((a, b) => compareVersions(b.version, a.version))};
    }),
    issues: raw.issues.map((entry): MarketIssue => {
      const row = record(entry);
      return {file: text(row.file, 512), code: text(row.code, 128), message: text(row.message, 2048)};
    })};
}
