// The cache Core itself serves to a package over the plugin transport (ADR 0018).
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginCacheError} from './errors.mts';
import {PluginCacheStore, PLUGIN_CACHE_LIMITS, type CacheValue} from './store.mts';

/** A package consumes it and can never provide it in Core's place. */
export const CORE_CACHE_CAPABILITY = 'core.cache';
const OPERATIONS: ReadonlySet<string> = new Set(['get', 'put', 'remove', 'hasMany', 'getMany']);
/** The manifest id rule; the cache directory of a package is named by it. */
const PLUGIN_ID = /^[a-z][a-z0-9_-]*$/u;
const HEX_DIGEST = /^[a-f0-9]{64}$/u;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const MAX_BATCH_REQUEST_KEYS = 512;
const MAX_BASE64_LENGTH = Math.ceil(PLUGIN_CACHE_LIMITS.valueMaxBytes / 3) * 4;

export interface CachedPackage {readonly manifest: JsonValue}

/** Values on the wire: `get` answers `{found, type?, bytes?}`, `hasMany` answers `{found}`,
 * `getMany` answers `{entries, truncated?}`, the others `{}`. */
export class PluginCacheService {
  private readonly identities = new Map<string, string>();
  private readonly retired = new Set<string>();

  constructor(private readonly options: {
    readonly store: PluginCacheStore;
    readonly catalog: {package(packageKey: string): Promise<CachedPackage>};
  }) {}

  /** The namespace follows the verified package, never a value chosen by the plugin. */
  private async identity(packageKey: string): Promise<string> {
    const known = this.identities.get(packageKey); if (known !== undefined) return known;
    const manifest = (await this.options.catalog.package(packageKey)).manifest;
    const id = isJsonObject(manifest) ? manifest.id : undefined;
    if (typeof id !== 'string' || id === 'core' || !PLUGIN_ID.test(id))
      throw new PluginCacheError('plugin_cache_entry_invalid', '插件包身份无效。', {packageKey});
    // A content key never changes meaning, so the package is not read again.
    this.identities.set(packageKey, id); return id;
  }
  private requireUsable(id: string): void {
    if (this.retired.has(id)) throw new PluginCacheError('plugin_cache_retired', '插件已安排卸载，缓存不再使用。', {pluginId: id});
  }
  private validateText(value: unknown, field: 'key' | 'keys' | 'type', maximum: number, allowEmpty: boolean): string {
    if (typeof value !== 'string' || (!allowEmpty && value.length === 0) || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value))
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目的键或类型无效。', {field});
    return value;
  }
  private text(payload: Readonly<Record<string, JsonValue>>, field: 'key' | 'type', maximum: number, allowEmpty: boolean): string {
    return this.validateText(payload[field], field, maximum, allowEmpty);
  }
  private keys(payload: Readonly<Record<string, JsonValue>>): string[] {
    const raw = payload.keys;
    if (!Array.isArray(raw) || raw.length > MAX_BATCH_REQUEST_KEYS)
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存批量请求的键列表无效。', {field: 'keys'});
    return raw.map(item => this.validateText(item, 'keys', PLUGIN_CACHE_LIMITS.keyMaxLength, false));
  }
  private decodeBase64(encoded: unknown): Uint8Array {
    if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > MAX_BASE64_LENGTH
      || encoded.length % 4 !== 0 || !BASE64_PATTERN.test(encoded))
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目的大小或编码无效。', {field: 'base64'});
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.byteLength === 0 || decoded.byteLength > PLUGIN_CACHE_LIMITS.valueMaxBytes)
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目的大小或编码无效。', {field: 'base64'});
    return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  }

  async run(packageKey: string, operation: string, payload: Readonly<Record<string, JsonValue>>): Promise<Record<string, JsonValue>> {
    if (!OPERATIONS.has(operation)) throw new PluginCacheError('plugin_cache_operation_unknown', '缓存没有此操作。', {operation});
    const pluginId = await this.identity(packageKey);
    this.requireUsable(pluginId);
    const {store} = this.options;
    if (operation === 'hasMany') {
      const found = await store.hasMany(pluginId, this.keys(payload));
      return {found: Object.fromEntries(found)};
    }
    if (operation === 'getMany') {
      const result = await store.getMany(pluginId, this.keys(payload));
      const entries = Object.fromEntries([...result.entries].map(([entryKey, value]) => [
        entryKey,
        {
          type: value.type,
          base64: Buffer.from(value.bytes.buffer, value.bytes.byteOffset, value.bytes.byteLength).toString('base64'),
        },
      ]));
      return result.truncated ? {entries, truncated: true} : {entries};
    }
    const key = this.text(payload, 'key', PLUGIN_CACHE_LIMITS.keyMaxLength, false);
    if (operation === 'get') {
      const value = await store.get(pluginId, key);
      if (value === undefined) return {found: false};
      return {found: true, type: value.type, bytes: Array.from(value.bytes)};
    }
    if (operation === 'remove') {await store.remove(pluginId, key); return {};}
    const type = this.text(payload, 'type', PLUGIN_CACHE_LIMITS.typeMaxLength, true);
    const hasBase64 = payload.base64 !== undefined;
    const hasBytes = payload.bytes !== undefined;
    if (hasBase64 && hasBytes)
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目只能提供一种字节编码。', {field: 'base64'});
    let data: Uint8Array;
    if (hasBase64) {
      data = this.decodeBase64(payload.base64);
    } else {
      const bytes = payload.bytes;
      // Integers arrive as exact bigint; a byte is never wider than one.
      if (!Array.isArray(bytes) || bytes.length === 0 || bytes.length > PLUGIN_CACHE_LIMITS.valueMaxBytes
        || !bytes.every(byte => typeof byte === 'bigint' && byte >= 0n && byte <= 255n))
        throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目的大小无效。', {field: 'bytes'});
      data = Uint8Array.from(bytes.map(byte => Number(byte)));
    }
    const value: CacheValue = {type, bytes: data};
    await store.put(pluginId, key, value); return {};
  }

  /** Read-only raw-byte lookup for the Core resource protocol, scoped strictly to
   * the verified installed package identity and refused once the plugin is retired. */
  async readByHash(packageKey: string, hash: string): Promise<CacheValue | undefined> {
    if (!HEX_DIGEST.test(packageKey))
      throw new PluginCacheError('plugin_cache_entry_invalid', '插件包身份无效。', {packageKey});
    if (!HEX_DIGEST.test(hash))
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目哈希无效。', {field: 'hash'});
    const pluginId = await this.identity(packageKey);
    this.requireUsable(pluginId);
    return this.options.store.getByHash(pluginId, hash);
  }

  /** The plugin is scheduled for removal and stays listed until the next start,
   * so it also loses its cache for the rest of this process instead of refilling it. */
  async removePlugin(pluginId: string): Promise<void> {
    this.retired.add(pluginId); await this.options.store.removePlugin(pluginId);
  }
}
