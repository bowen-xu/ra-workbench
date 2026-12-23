import type {PluginCache} from "@research-assistant/workbench-sdk/activation";
import {getAppRuntime} from "../appRuntime";
import {invoke} from "../platformCore";
import {createBrowserPluginCache, PLUGIN_CACHE_LIMITS} from "./browserPluginCache";
import {PLUGIN_OPERATION_COMMAND} from "./pluginTransport";

export type PluginCacheErrorCode =
  | "plugin_cache_unavailable" | "plugin_cache_closed" | "plugin_cache_entry_invalid" | "plugin_cache_runtime_replaced";
export interface HostPluginCache extends PluginCache {
  getMany(keys: readonly string[]): Promise<ReadonlyMap<string, Blob>>;
  resolveUrls?: (keys: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  close(): void;
}
export interface PluginCacheOptions {
  readonly pluginId: string;
  /** Absent in previews and static activation; the cache then stays in this browser profile. */
  readonly packageKey: string | undefined;
  /** Throws once the owning instance no longer admits work. */
  readonly admit: () => void;
}

const isByte = (value: unknown): boolean => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const BATCH_GET_MAX_KEYS = 64;
const BATCH_HAS_MAX_KEYS = 512;
const BASE64_ENCODE_CHUNK = 0x4000;

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_ENCODE_CHUNK) {
    const chunk = bytes.subarray(offset, offset + BASE64_ENCODE_CHUNK);
    parts.push(String.fromCharCode(...chunk));
  }
  return btoa(parts.join(""));
}

function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> | undefined {
  if (encoded.length === 0 || encoded.length % 4 !== 0 || !BASE64_PATTERN.test(encoded)) return undefined;
  let binary: string;
  try {binary = atob(encoded);} catch {return undefined;}
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Core's cache of one plugin instance (ADR 0018). The desktop stores through Core's
 * file cache over the plugin transport. A browser or preview host keeps the same
 * contract on IndexedDB. The plugin sees one interface and never selects storage. */
export function createPluginCache({pluginId, packageKey, admit}: PluginCacheOptions): HostPluginCache {
  const runtime = getAppRuntime();
  const browser = createBrowserPluginCache(pluginId);
  const throughCore = runtime.mode === "desktop" && packageKey !== undefined;
  let open = true;
  const failure = (code: PluginCacheErrorCode, message: string): Error =>
    Object.assign(new Error(`${code}：${message}`), {code, pluginId, ...(packageKey === undefined ? {} : {packageKey})});
  const requireOpen = (): void => {
    if (!open) throw failure("plugin_cache_closed", "插件实例已结束。");
    admit();
  };
  // The same limits Core enforces, so a caller learns of a bad entry before any transport.
  const requireKey = (key: string): void => {
    if (typeof key !== "string" || key.length === 0 || key.length > PLUGIN_CACHE_LIMITS.keyMaxLength || /[\u0000-\u001f\u007f]/u.test(key))
      throw failure("plugin_cache_entry_invalid", "缓存键必须是 1 到 512 个字符，且不含控制字符。");
  };
  const requireKeys = (keys: readonly string[]): string[] => {
    if (!Array.isArray(keys)) throw failure("plugin_cache_entry_invalid", "缓存键列表无效。");
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const key of keys) {
      requireKey(key);
      if (seen.has(key)) continue;
      seen.add(key); unique.push(key);
    }
    return unique;
  };
  const requireValue = (value: Blob): void => {
    if (!(value instanceof Blob) || value.size === 0 || value.size > PLUGIN_CACHE_LIMITS.valueMaxBytes
      || value.type.length > PLUGIN_CACHE_LIMITS.typeMaxLength || /[\u0000-\u001f\u007f]/u.test(value.type))
      throw failure("plugin_cache_entry_invalid", "缓存值必须是 1 字节到 8 MiB 的二进制对象。");
  };
  // Declared Core failures arrive as plain wire objects; callers get an Error either way.
  const asError = (cause: unknown): Error => {
    if (cause instanceof Error) return cause;
    if (cause !== null && typeof cause === "object" && "code" in cause && typeof cause.code === "string" && "message" in cause && typeof cause.message === "string")
      return Object.assign(new Error(cause.message), cause);
    return failure("plugin_cache_unavailable", "Core 缓存没有应答。");
  };
  const send = async <T>(operation: "get" | "put" | "remove" | "hasMany" | "getMany", payload: Readonly<Record<string, unknown>>): Promise<T> => {
    if (getAppRuntime() !== runtime)
      throw failure("plugin_cache_runtime_replaced", "原工作台运行时已替换，未向新存储重放缓存操作。");
    try {return await invoke<T>(PLUGIN_OPERATION_COMMAND, {packageKey, capability: "core.cache", operation, payload});}
    catch (cause) {throw asError(cause);}
  };
  const baseCache: HostPluginCache = {
    async get(key) {
      requireOpen(); requireKey(key);
      if (!throughCore) return browser.get(key);
      const reply = await send<unknown>("get", {key});
      if (reply === null || typeof reply !== "object" || !("found" in reply)) throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
      const {found, type, bytes} = reply as {found?: unknown; type?: unknown; bytes?: unknown};
      if (found === false) return undefined;
      if (found !== true || typeof type !== "string" || !Array.isArray(bytes) || !bytes.every(isByte))
        throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
      return new Blob([Uint8Array.from(bytes)], {type});
    },
    async getMany(keys) {
      requireOpen();
      const unique = requireKeys(keys);
      if (unique.length === 0) return new Map<string, Blob>();
      if (!throughCore) return browser.getMany(unique);
      const result = new Map<string, Blob>();
      for (let offset = 0; offset < unique.length; offset += BATCH_GET_MAX_KEYS) {
        let pending = unique.slice(offset, offset + BATCH_GET_MAX_KEYS);
        while (pending.length > 0) {
          const reply = await send<unknown>("getMany", {keys: pending});
          if (reply === null || typeof reply !== "object" || !("entries" in reply))
            throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
          const {entries, truncated} = reply as {entries?: unknown; truncated?: unknown};
          if (entries === null || typeof entries !== "object" || Array.isArray(entries)
            || (truncated !== undefined && typeof truncated !== "boolean"))
            throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
          const record = entries as Record<string, unknown>;
          let lastHitIndex = -1;
          for (let i = 0; i < pending.length; i++) {
            const key = pending[i]!;
            if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
            const entry = record[key];
            if (entry === null || typeof entry !== "object" || Array.isArray(entry))
              throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
            const {type, base64} = entry as {type?: unknown; base64?: unknown};
            if (typeof type !== "string" || typeof base64 !== "string")
              throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
            const bytes = base64ToBytes(base64);
            if (bytes === undefined) throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
            result.set(key, new Blob([bytes], {type}));
            lastHitIndex = i;
          }
          if (truncated !== true) break;
          if (lastHitIndex < 0) throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
          pending = pending.slice(lastHitIndex + 1);
        }
      }
      return result;
    },
    ...(throughCore ? {
      async resolveUrls(keys: readonly string[]) {
        requireOpen();
        const unique = requireKeys(keys);
        if (unique.length === 0) return new Map<string, string>();
        const result = new Map<string, string>();
        for (let offset = 0; offset < unique.length; offset += BATCH_HAS_MAX_KEYS) {
          const slice = unique.slice(offset, offset + BATCH_HAS_MAX_KEYS);
          const reply = await send<unknown>("hasMany", {keys: slice});
          if (reply === null || typeof reply !== "object" || !("found" in reply))
            throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
          const {found} = reply as {found?: unknown};
          if (found === null || typeof found !== "object" || Array.isArray(found))
            throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
          const record = found as Record<string, unknown>;
          for (const key of slice) {
            if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
            const hash = record[key];
            if (typeof hash !== "string" || !HASH_PATTERN.test(hash))
              throw failure("plugin_cache_unavailable", "Core 缓存的应答无效。");
            result.set(key, `ra-workbench://app/plugin-cache/${packageKey}/${hash}`);
          }
        }
        return result;
      },
    } : {}),
    async put(key, value) {
      requireOpen(); requireKey(key); requireValue(value);
      if (!throughCore) return browser.put(key, value);
      const bytes = new Uint8Array(await value.arrayBuffer());
      await send("put", {key, type: value.type, base64: bytesToBase64(bytes)});
    },
    async remove(key) {
      requireOpen(); requireKey(key);
      if (!throughCore) return browser.remove(key);
      await send("remove", {key});
    },
    close() {open = false;},
  };
  return Object.freeze(baseCache);
}
