import {PREVIEW_STORAGE_PREFIX, registerAppStoragePrefix} from "../appStorage";

const fallbackBackings = new WeakMap<object, Storage>();

function resolveBacking(backing: Storage): Storage {
  if (typeof backing?.getItem === "function") return backing;
  const key = backing && typeof backing === "object" ? backing : fallbackBackings;
  let store = fallbackBackings.get(key);
  if (!store) {
    const map = new Map<string, string>();
    store = {
      get length() { return map.size; },
      key: i => Array.from(map.keys())[i] ?? null,
      getItem: k => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: k => { map.delete(k); },
      clear: () => { map.clear(); },
    };
    fallbackBackings.set(key, store);
  }
  return store;
}

/** Test fixture only; production preview storage is IndexedDB. */
export function createTestNamespacedStorage(backing: Storage, prefix = PREVIEW_STORAGE_PREFIX): Storage {
  const target = resolveBacking(backing);
  const keys = () => Array.from({length: target.length}, (_, i) => target.key(i)).filter((key): key is string => key !== null && key.startsWith(prefix));
  const storage: Storage = {
    get length() { return keys().length; },
    key: i => keys()[i]?.slice(prefix.length) ?? null,
    getItem: key => target.getItem(prefix + key),
    setItem: (key, value) => target.setItem(prefix + key, value),
    removeItem: key => target.removeItem(prefix + key),
    clear: () => { for (const key of keys()) target.removeItem(key); },
  };
  registerAppStoragePrefix(storage, prefix);
  return storage;
}
