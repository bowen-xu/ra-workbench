// Disposable byte cache of plugins (ADR 0018). One file per key under
// <root>/<plugin id>/<sha256(key)>: a JSON header line, then the bytes.
import {createHash, randomBytes} from 'node:crypto';
import {lstat, mkdir, open, readdir, rename, rm, utimes} from 'node:fs/promises';
import path from 'node:path';
import {AsyncMutex} from '../../storage/synchronization.mts';
import {PluginCacheError} from './errors.mts';

export const PLUGIN_CACHE_LIMITS = Object.freeze({
  keyMaxLength: 512, typeMaxLength: 128, valueMaxBytes: 8 * 1024 * 1024,
  pluginMaxBytes: 64 * 1024 * 1024, idleMs: 30 * 24 * 60 * 60 * 1000,
  batchMaxKeys: 64, batchMaxBytes: 16 * 1024 * 1024,
});
const HEADER_FORMAT = 1;
const MAX_HEADER_BYTES = 4096;
/** The manifest id rule; a cache directory is named by it. */
const PLUGIN_ID = /^[a-z][a-z0-9_-]*$/u;
const FILE_NAME = /^[a-f0-9]{64}$/u;

export interface CacheValue {readonly type: string; readonly bytes: Uint8Array}
export interface CacheBatchResult {readonly entries: ReadonlyMap<string, CacheValue>; readonly truncated: boolean}
interface Entry {size: number; accessedAt: number}
interface Index {entries: Map<string, Entry>; total: number}

const missing = (cause: unknown): boolean => (cause as NodeJS.ErrnoException).code === 'ENOENT';
const fileName = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex');

function encodeEntry(key: string, value: CacheValue): Buffer {
  // JSON escapes line feeds, so the header is always exactly one line.
  const header = JSON.stringify({format: HEADER_FORMAT, key, type: value.type, length: value.bytes.byteLength});
  return Buffer.concat([Buffer.from(header, 'utf8'), Buffer.from('\n'), Buffer.from(value.bytes)]);
}
function decodeEntry(bytes: Buffer): CacheValue | undefined {
  const lineFeed = bytes.indexOf(0x0a);
  if (lineFeed < 0 || lineFeed > MAX_HEADER_BYTES) return undefined;
  let header: unknown;
  try {header = JSON.parse(bytes.subarray(0, lineFeed).toString('utf8'));} catch {return undefined;}
  if (header === null || typeof header !== 'object') return undefined;
  const {format, type, length} = header as Record<string, unknown>;
  if (format !== HEADER_FORMAT || typeof type !== 'string' || typeof length !== 'number'
    || length !== bytes.byteLength - lineFeed - 1) return undefined;
  return {type, bytes: new Uint8Array(bytes.subarray(lineFeed + 1))};
}

/** Core is the only writer, so each plugin's file list is read once per process
 * and then kept. A file that disappeared since then makes the list be read again. */
export class PluginCacheStore {
  private readonly root: string;
  private readonly now: () => number;
  private readonly quota: number;
  private readonly idleMs: number;
  private readonly batchMaxKeys: number;
  private readonly batchMaxBytes: number;
  private readonly locks = new Map<string, AsyncMutex<void>>();
  private readonly indexes = new Map<string, Index | undefined>();

  constructor(options: {readonly root: string; readonly now?: () => number;
    /** Fixtures shrink the quota; production keeps the shared limits. */
    readonly limits?: {readonly pluginMaxBytes?: number; readonly idleMs?: number;
      readonly batchMaxKeys?: number; readonly batchMaxBytes?: number}}) {
    this.root = options.root; this.now = options.now ?? Date.now;
    this.quota = options.limits?.pluginMaxBytes ?? PLUGIN_CACHE_LIMITS.pluginMaxBytes;
    this.idleMs = options.limits?.idleMs ?? PLUGIN_CACHE_LIMITS.idleMs;
    this.batchMaxKeys = options.limits?.batchMaxKeys ?? PLUGIN_CACHE_LIMITS.batchMaxKeys;
    this.batchMaxBytes = options.limits?.batchMaxBytes ?? PLUGIN_CACHE_LIMITS.batchMaxBytes;
  }

  private directory(pluginId: string): string {
    if (pluginId === 'core' || !PLUGIN_ID.test(pluginId))
      throw new PluginCacheError('plugin_cache_entry_invalid', '插件缓存身份无效。', {pluginId});
    return path.join(this.root, pluginId);
  }
  private lock(pluginId: string): AsyncMutex<void> {
    let lock = this.locks.get(pluginId);
    if (!lock) {lock = new AsyncMutex<void>(undefined); this.locks.set(pluginId, lock);}
    return lock;
  }
  private async index(pluginId: string, directory: string): Promise<Index> {
    const known = this.indexes.get(pluginId); if (known) return known;
    const index = await this.scan(directory); this.indexes.set(pluginId, index); return index;
  }
  /** Drops what is not a live entry, then the least recently used entries above the plugin's quota. */
  private async scan(directory: string): Promise<Index> {
    const index: Index = {entries: new Map(), total: 0};
    const names = await readdir(directory).catch((cause: unknown) => {if (missing(cause)) return [] as string[]; throw cause;});
    const now = this.now();
    for (const name of names) {
      const file = path.join(directory, name);
      const info = FILE_NAME.test(name) ? await lstat(file).catch(() => null) : null;
      // Temporary files of interrupted writes, foreign names and idle entries.
      if (info === null || !info.isFile() || now - info.mtimeMs > this.idleMs) {
        await rm(file, {force: true, recursive: true}); continue;
      }
      index.entries.set(name, {size: info.size, accessedAt: info.mtimeMs}); index.total += info.size;
    }
    return this.evict(directory, index);
  }
  private async evict(directory: string, index: Index): Promise<Index> {
    if (index.total <= this.quota) return index;
    for (const [name, entry] of [...index.entries].sort((left, right) => left[1].accessedAt - right[1].accessedAt)) {
      if (index.total <= this.quota) break;
      await rm(path.join(directory, name), {force: true}); index.entries.delete(name); index.total -= entry.size;
    }
    return index;
  }
  private forget(index: Index, name: string): void {
    const known = index.entries.get(name);
    if (known) {index.entries.delete(name); index.total -= known.size;}
  }
  /** Reads an entry that is known to exist in the in-memory index. Only an indexed
   * entry disappearing on disk invalidates the cached directory index. */
  private async readEntry(pluginId: string, directory: string, index: Index, name: string): Promise<CacheValue | undefined> {
    const file = path.join(directory, name);
    let handle;
    try {handle = await open(file, 'r');}
    catch (cause) {
      if (!missing(cause)) throw cause;
      // Removed outside this process: the file list is no longer what the directory holds.
      this.forget(index, name); this.indexes.set(pluginId, undefined); return undefined;
    }
    let value: CacheValue | undefined, stale = false;
    try {
      const info = await handle.stat(), bytes = await handle.readFile();
      value = decodeEntry(bytes);
      stale = value === undefined || info.size > MAX_HEADER_BYTES + PLUGIN_CACHE_LIMITS.valueMaxBytes;
      if (!stale) {
        // Reading counts as use, so entries that are shown stay and stale ones go first.
        const now = this.now(); await handle.utimes(now / 1000, now / 1000);
        const prior = index.entries.get(name);
        if (prior) index.total -= prior.size;
        index.entries.set(name, {size: info.size, accessedAt: now});
        index.total += info.size;
      }
    } finally {await handle.close();}
    // An entry that fails its header or length is a miss, and is not kept.
    if (stale) {await rm(file, {force: true}); this.forget(index, name); return undefined;}
    return value;
  }

  async get(pluginId: string, key: string): Promise<CacheValue | undefined> {
    const directory = this.directory(pluginId), name = fileName(key);
    return this.lock(pluginId).run(async () => {
      const index = await this.index(pluginId, directory);
      if (!index.entries.has(name)) return undefined;
      return this.readEntry(pluginId, directory, index, name);
    });
  }
  /** Pure in-memory index probe: zero disk reads after the initial scan. */
  async hasMany(pluginId: string, keys: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const directory = this.directory(pluginId);
    if (keys.length === 0) return new Map();
    return this.lock(pluginId).run(async () => {
      const index = await this.index(pluginId, directory);
      const found = new Map<string, string>();
      for (const key of keys) {
        if (found.has(key)) continue;
        const name = fileName(key);
        if (index.entries.has(name)) found.set(key, name);
      }
      return found;
    });
  }
  /** Batch read under one plugin lock, bounded by key count and total payload bytes. */
  async getMany(pluginId: string, keys: readonly string[]): Promise<CacheBatchResult> {
    const directory = this.directory(pluginId);
    if (keys.length === 0) return {entries: new Map(), truncated: false};
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) continue;
      seen.add(key); unique.push(key);
    }
    return this.lock(pluginId).run(async () => {
      const index = await this.index(pluginId, directory);
      const entries = new Map<string, CacheValue>();
      let totalBytes = 0;
      let truncated = false;
      for (let i = 0; i < unique.length; i++) {
        if (i >= this.batchMaxKeys) {truncated = true; break;}
        const key = unique[i]!;
        const name = fileName(key);
        if (!index.entries.has(name)) continue;
        const value = await this.readEntry(pluginId, directory, index, name);
        if (value === undefined) continue;
        if (entries.size > 0 && totalBytes + value.bytes.byteLength > this.batchMaxBytes) {
          truncated = true; break;
        }
        entries.set(key, value);
        totalBytes += value.bytes.byteLength;
      }
      return {entries, truncated};
    });
  }
  /** Reads a cache entry by its validated SHA-256 digest name for read-only resource streaming. */
  async getByHash(pluginId: string, hashName: string): Promise<CacheValue | undefined> {
    const directory = this.directory(pluginId);
    if (!FILE_NAME.test(hashName))
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目哈希无效。', {field: 'hash'});
    return this.lock(pluginId).run(async () => {
      const index = await this.index(pluginId, directory);
      if (!index.entries.has(hashName)) return undefined;
      return this.readEntry(pluginId, directory, index, hashName);
    });
  }
  async put(pluginId: string, key: string, value: CacheValue): Promise<void> {
    const directory = this.directory(pluginId), name = fileName(key);
    const entry = encodeEntry(key, value), now = this.now();
    await mkdir(directory, {recursive: true});
    await this.lock(pluginId).run(async () => {
      const index = await this.index(pluginId, directory);
      const temporary = path.join(directory, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        const handle = await open(temporary, 'wx');
        try {await handle.writeFile(entry);} finally {await handle.close();}
        // Reads and writes share one clock, so a later run sees the same use order.
        await utimes(temporary, now / 1000, now / 1000);
        await rename(temporary, path.join(directory, name));
      } catch (cause) {await rm(temporary, {force: true}); throw cause;}
      this.forget(index, name);
      index.entries.set(name, {size: entry.byteLength, accessedAt: now}); index.total += entry.byteLength;
      await this.evict(directory, index);
    });
  }
  async remove(pluginId: string, key: string): Promise<void> {
    const directory = this.directory(pluginId), name = fileName(key);
    await this.lock(pluginId).run(async () => {
      await rm(path.join(directory, name), {force: true});
      const index = this.indexes.get(pluginId); if (index) this.forget(index, name);
    });
  }
  /** The plugin is gone; nothing of it is read again. */
  async removePlugin(pluginId: string): Promise<void> {
    const directory = this.directory(pluginId);
    await this.lock(pluginId).run(async () => {
      this.indexes.delete(pluginId); await rm(directory, {recursive: true, force: true});
    });
  }
}
