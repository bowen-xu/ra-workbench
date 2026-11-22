import type {NoteCatalogRuntime} from "@research-assistant/data/notes";
import {NotesGatewayError,NOTE_CATALOG_COLLATION_VERSION} from "@research-assistant/data/notes";
import {createNoteTextProjection,noteReverseKey} from "@research-assistant/note-query";

// Loading is lazy: a persisted recent-page query does not initialize DuckDB.
let pending: Promise<NoteCatalogRuntime> | undefined;
export function loadBrowserNoteCatalogRuntime(): Promise<NoteCatalogRuntime> {
  if (pending) return pending;
  pending = (async () => {
    const worker = new Worker(new URL("./browserNoteCatalogWorker.ts", import.meta.url), {type: "module"});
    const text = createNoteTextProjection();
    let sequence = 0;
    const exactKeys = new Map<string, Uint8Array>();
    const requests = new Map<number, {resolve: (key: Uint8Array) => void; reject: (reason: unknown) => void}>();
    worker.onmessage = event => {
      const result = event.data as {id?: unknown; ok?: unknown; key?: unknown; message?: unknown};
      if (typeof result.id !== "number") return;
      const request = requests.get(result.id); if (!request) return;
      requests.delete(result.id);
      if (result.ok === true && result.key instanceof Uint8Array) request.resolve(result.key);
      else request.reject(new NotesGatewayError("index_failed", typeof result.message === "string" ? result.message : "note_catalog_collation_unavailable：浏览器排序 worker 失败。"));
    };
    worker.onerror = event => {for (const request of requests.values()) request.reject(event.error ?? new Error(event.message)); requests.clear();};
    const sortKeyAsync = (value: string) => {
      const cached = exactKeys.get(value); if (cached) return Promise.resolve(cached);
      return new Promise<Uint8Array>((resolve, reject) => {
        const id = ++sequence;
        requests.set(id, {resolve: key => {exactKeys.set(value, key); resolve(key);}, reject});
        worker.postMessage({id, kind: "sortKey", text: value});
      });
    };
    const runtime: NoteCatalogRuntime = {
        collationVersion: NOTE_CATALOG_COLLATION_VERSION,
        normalizationVersion: text.normalizationVersion,
        // IndexedDB transactions cannot survive an awaited worker round-trip.
        // Catalog writes therefore use this deterministic UTF-8 fallback; the
        // exact DuckDB/ICU key remains available through sortKeyAsync for
        // merge/query paths that are already outside a live transaction.
        sortKey: value => exactKeys.get(value) ?? new TextEncoder().encode(value),
        sortKeyAsync,
        prepareSortKeys: async values => {await Promise.all([...new Set(values)].map(value => sortKeyAsync(value)));},
        reverseKey: noteReverseKey,
        fold: value => text.fold(value),
        terms: value => text.queryTerms(value),
        displayTitle: (body, quote, fallback) => text.displayTitle(body, quote, fallback),
      };
      if (!runtime.normalizationVersion.startsWith("icu4x-2.4.0/"))
        throw new NotesGatewayError("index_failed", "note_catalog_runtime_version：笔记查询组件版本不匹配，请重新构建应用。");
      return runtime;
  })().catch(reason => {
    pending = undefined;
    throw reason instanceof NotesGatewayError ? reason : new NotesGatewayError("index_failed", `note_catalog_runtime_unavailable：${reason instanceof Error ? reason.message : String(reason)}`);
  });
  return pending;
}
