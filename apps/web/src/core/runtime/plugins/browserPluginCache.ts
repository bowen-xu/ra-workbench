// Browser and preview storage of the plugin cache (ADR 0018). It keeps the limits
// of Core's file cache. IndexedDB holds the bytes when the browser has it; otherwise
// the entries last for this session only. Pictures can always be taken again.
import type {PluginCache} from "@research-assistant/workbench-sdk/activation";

export const PLUGIN_CACHE_LIMITS = Object.freeze({
  keyMaxLength: 512, typeMaxLength: 128, valueMaxBytes: 8 * 1024 * 1024,
  pluginMaxBytes: 64 * 1024 * 1024, idleMs: 30 * 24 * 60 * 60 * 1000,
});
const DATABASE = "research-assistant.plugin-cache";
const META = "meta", OBJECTS = "objects";

interface EntryMeta {readonly key: string; readonly size: number; readonly accessedAt: number}
interface Stored {readonly type: string; readonly bytes: Uint8Array<ArrayBuffer>}
interface Backend {
  /** Reading counts as use. */
  get(key: string, now: number): Promise<Stored | undefined>;
  put(key: string, value: Stored, now: number): Promise<void>;
  remove(key: string): Promise<void>;
}
export type PluginCacheLimits = {readonly pluginMaxBytes: number; readonly idleMs: number};

const unavailable = (): Error => Object.assign(new Error("plugin_cache_unavailable"), {code: "plugin_cache_unavailable"});

/** Entries to delete once `keep` was used at `now`: the idle ones, then the least
 * recently used ones above the quota. `keep` itself is never among them. */
export function planEviction(entries: readonly EntryMeta[], keep: string, now: number, limits: PluginCacheLimits = PLUGIN_CACHE_LIMITS): string[] {
  const doomed = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    if (entry.key !== keep && now - entry.accessedAt > limits.idleMs) doomed.add(entry.key);
    else total += entry.size;
  }
  const live = entries.filter(entry => entry.key !== keep && !doomed.has(entry.key)).sort((left, right) => left.accessedAt - right.accessedAt);
  for (const entry of live) {
    if (total <= limits.pluginMaxBytes) break;
    doomed.add(entry.key); total -= entry.size;
  }
  return [...doomed];
}

function memoryBackend(limits: PluginCacheLimits): Backend {
  const entries = new Map<string, EntryMeta & {readonly value: Stored}>();
  return {
    async get(key, now) {
      const entry = entries.get(key); if (!entry) return undefined;
      entries.set(key, {...entry, accessedAt: now}); return entry.value;
    },
    async put(key, value, now) {
      entries.set(key, {key, size: value.bytes.byteLength, accessedAt: now, value});
      for (const doomed of planEviction([...entries.values()], key, now, limits)) entries.delete(doomed);
    },
    async remove(key) {entries.delete(key);},
  };
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase | undefined> {
  return new Promise<IDBDatabase | undefined>(resolve => {
    let request: IDBOpenDBRequest;
    try {request = factory.open(DATABASE, 1);} catch {resolve(undefined); return;}
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(META)) database.createObjectStore(META, {keyPath: ["pluginId", "key"]}).createIndex("byPlugin", "pluginId");
      if (!database.objectStoreNames.contains(OBJECTS)) database.createObjectStore(OBJECTS, {keyPath: ["pluginId", "key"]});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
    request.onblocked = () => resolve(undefined);
  });
}

/** Sizes and use times live apart from the bytes, so eviction never reads the bytes. */
function indexedDbBackend(database: IDBDatabase, pluginId: string, limits: PluginCacheLimits): Backend {
  const settled = <T>(request: IDBRequest<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? unavailable());
  });
  const transact = async <T>(action: (meta: IDBObjectStore, objects: IDBObjectStore) => Promise<T>): Promise<T> => {
    const transaction = database.transaction([META, OBJECTS], "readwrite");
    const result = await action(transaction.objectStore(META), transaction.objectStore(OBJECTS));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? unavailable());
    });
    return result;
  };
  return {
    get: (key, now) => transact(async (meta, objects) => {
      const path = [pluginId, key], record = await settled(meta.get(path)) as (EntryMeta & {readonly type: string}) | undefined;
      if (record === undefined) return undefined;
      const stored = await settled(objects.get(path)) as {readonly bytes: Uint8Array} | undefined;
      // Bytes without their record are not an entry.
      if (stored === undefined) {await settled(meta.delete(path)); return undefined;}
      await settled(meta.put({...record, accessedAt: now}));
      return {type: record.type, bytes: new Uint8Array(stored.bytes)};
    }),
    put: (key, value, now) => transact(async (meta, objects) => {
      const path = [pluginId, key];
      await settled(objects.put({pluginId, key, bytes: new Uint8Array(value.bytes)}));
      await settled(meta.put({pluginId, key, type: value.type, size: value.bytes.byteLength, accessedAt: now}));
      const entries: EntryMeta[] = [];
      await new Promise<void>((resolve, reject) => {
        const cursor = meta.index("byPlugin").openCursor(IDBKeyRange.only(pluginId));
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (!at) {resolve(); return;}
          const record = at.value as EntryMeta;
          entries.push({key: record.key, size: record.size, accessedAt: record.accessedAt}); at.continue();
        };
        cursor.onerror = () => reject(cursor.error ?? unavailable());
      });
      for (const doomed of planEviction(entries, key, now, limits)) {
        await settled(meta.delete([pluginId, doomed])); await settled(objects.delete([pluginId, doomed]));
      }
    }),
    remove: async key => {
      await transact(async (meta, objects) => {
        await settled(meta.delete([pluginId, key])); await settled(objects.delete([pluginId, key]));
      });
    },
  };
}

/** One plugin's entries of the current browser profile. IndexedDB is chosen once;
 * a browser without it keeps the entries for this session only. The host selects
 * `factory`, `now` and `limits`; tests pass their own. */
export function createBrowserPluginCache(pluginId: string, options: {
  readonly factory?: IDBFactory | undefined; readonly now?: () => number; readonly limits?: PluginCacheLimits;
} = {}): PluginCache {
  const now = options.now ?? Date.now;
  const factory = options.factory === undefined ? globalThis.indexedDB : options.factory;
  const limits = options.limits ?? PLUGIN_CACHE_LIMITS;
  let backend: Promise<Backend> | undefined;
  const current = (): Promise<Backend> => backend ??= (async () => {
    const database = factory ? await openDatabase(factory) : undefined;
    return database ? indexedDbBackend(database, pluginId, limits) : memoryBackend(limits);
  })();
  const call = <T>(run: (backend: Backend) => Promise<T>): Promise<T> => current().then(run);
  return Object.freeze({
    get: async key => {
      const stored = await call(backend => backend.get(key, now()));
      return stored === undefined ? undefined : new Blob([stored.bytes], {type: stored.type});
    },
    put: async (key, value) => {
      const bytes = new Uint8Array(await value.arrayBuffer());
      await call(backend => backend.put(key, {type: value.type, bytes}, now()));
    },
    remove: key => call(backend => backend.remove(key)),
  } satisfies PluginCache);
}
