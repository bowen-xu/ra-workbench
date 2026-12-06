// The cache Core itself serves to a package over the plugin transport (ADR 0018).
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginCacheError} from './errors.mts';
import {PluginCacheStore, PLUGIN_CACHE_LIMITS, type CacheValue} from './store.mts';

/** A package consumes it and can never provide it in Core's place. */
export const CORE_CACHE_CAPABILITY = 'core.cache';
const OPERATIONS: ReadonlySet<string> = new Set(['get', 'put', 'remove']);
/** The manifest id rule; the cache directory of a package is named by it. */
const PLUGIN_ID = /^[a-z][a-z0-9_-]*$/u;

export interface CachedPackage {readonly manifest: JsonValue}

/** Values on the wire: `get` answers `{found, type?, bytes?}`, the others `{}`. */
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
  private text(payload: Readonly<Record<string, JsonValue>>, field: 'key' | 'type', maximum: number, allowEmpty: boolean): string {
    const value = payload[field];
    if (typeof value !== 'string' || (!allowEmpty && value.length === 0) || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value))
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目的键或类型无效。', {field});
    return value;
  }

  async run(packageKey: string, operation: string, payload: Readonly<Record<string, JsonValue>>): Promise<Record<string, JsonValue>> {
    if (!OPERATIONS.has(operation)) throw new PluginCacheError('plugin_cache_operation_unknown', '缓存没有此操作。', {operation});
    const pluginId = await this.identity(packageKey);
    this.requireUsable(pluginId);
    const {store} = this.options;
    const key = this.text(payload, 'key', PLUGIN_CACHE_LIMITS.keyMaxLength, false);
    if (operation === 'get') {
      const value = await store.get(pluginId, key);
      if (value === undefined) return {found: false};
      return {found: true, type: value.type, bytes: Array.from(value.bytes)};
    }
    if (operation === 'remove') {await store.remove(pluginId, key); return {};}
    const type = this.text(payload, 'type', PLUGIN_CACHE_LIMITS.typeMaxLength, true), bytes = payload.bytes;
    // Integers arrive as exact bigint; a byte is never wider than one.
    if (!Array.isArray(bytes) || bytes.length === 0 || bytes.length > PLUGIN_CACHE_LIMITS.valueMaxBytes
      || !bytes.every(byte => typeof byte === 'bigint' && byte >= 0n && byte <= 255n))
      throw new PluginCacheError('plugin_cache_entry_invalid', '缓存条目的大小无效。', {field: 'bytes'});
    const value: CacheValue = {type, bytes: Uint8Array.from(bytes.map(byte => Number(byte)))};
    await store.put(pluginId, key, value); return {};
  }

  /** The plugin is scheduled for removal and stays listed until the next start,
   * so it also loses its cache for the rest of this process instead of refilling it. */
  async removePlugin(pluginId: string): Promise<void> {
    this.retired.add(pluginId); await this.options.store.removePlugin(pluginId);
  }
}
