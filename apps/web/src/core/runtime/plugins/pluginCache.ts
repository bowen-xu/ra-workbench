import type {PluginCache} from "@research-assistant/workbench-sdk/activation";
import {getAppRuntime} from "../appRuntime";
import {invoke} from "../platformCore";
import {createBrowserPluginCache, PLUGIN_CACHE_LIMITS} from "./browserPluginCache";
import {PLUGIN_OPERATION_COMMAND} from "./pluginTransport";

export type PluginCacheErrorCode =
  | "plugin_cache_unavailable" | "plugin_cache_closed" | "plugin_cache_entry_invalid" | "plugin_cache_runtime_replaced";
export interface HostPluginCache extends PluginCache {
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
  const send = async <T>(operation: "get" | "put" | "remove", payload: Readonly<Record<string, unknown>>): Promise<T> => {
    if (getAppRuntime() !== runtime)
      throw failure("plugin_cache_runtime_replaced", "原工作台运行时已替换，未向新存储重放缓存操作。");
    try {return await invoke<T>(PLUGIN_OPERATION_COMMAND, {packageKey, capability: "core.cache", operation, payload});}
    catch (cause) {throw asError(cause);}
  };
  return Object.freeze({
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
    async put(key, value) {
      requireOpen(); requireKey(key); requireValue(value);
      if (!throughCore) return browser.put(key, value);
      await send("put", {key, type: value.type, bytes: Array.from(new Uint8Array(await value.arrayBuffer()))});
    },
    async remove(key) {
      requireOpen(); requireKey(key);
      if (!throughCore) return browser.remove(key);
      await send("remove", {key});
    },
    close() {open = false;},
  } satisfies HostPluginCache);
}
