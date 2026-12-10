import {decodeNoteDocument, noteDocumentPlainText, type NotePage, type NoteReadingSource, type NoteLink} from "@research-assistant/core/notes";
import {projectNoteCatalogHeader, noteSearchGrams, NOTE_SEARCH_GRAM_VERSION, type NoteCatalogHeader, type NoteCatalogRuntime, NotesGatewayError} from "@research-assistant/data/notes";
import {browserCatalogStores,catalogRequest,catalogTransactionDone, type BrowserCatalogBody, type BrowserCatalogState} from "./browserNoteCatalogStore";
import type {NoteWrite} from "./browserNotesDatabase";
import {catalogPostingUpdater} from "./browserCatalogPostings";

import {invalidateCatalogScope} from "./browserNoteCatalogScopes";

/** A candidate engine or normalization change invalidates only derived data.
 * Canonical pages/documents remain untouched while the next query rebuilds the
 * projection from its resumable metadata/body passes. */
export async function resetBrowserNoteCatalogProjection(database: IDBDatabase): Promise<void> {
  const transaction = database.transaction(browserCatalogStores,"readwrite"), done = catalogTransactionDone(transaction);
  try {
    for (const store of browserCatalogStores) transaction.objectStore(store).clear();
    await done;
  } catch (reason) {
    try {transaction.abort();} catch { /* completed */ }
    await done.catch(() => undefined);
    throw reason;
  }
}

export function isBrowserNoteCatalogProjectionVersionMismatch(reason: unknown): reason is NotesGatewayError {
  return reason instanceof NotesGatewayError && reason.code === "index_failed" && reason.message.includes("note_catalog_projection_version");
}

export function assertBrowserNoteCatalogProjectionVersion(state: BrowserCatalogState | undefined, runtime: NoteCatalogRuntime): void {
  if (state && (state.gramVersion !== NOTE_SEARCH_GRAM_VERSION || state.collationVersion !== runtime.collationVersion || state.normalizationVersion !== runtime.normalizationVersion))
    throw new NotesGatewayError("index_failed", "note_catalog_projection_version：笔记查询投影版本已变化，请重建派生索引，原始笔记未改动。");
}

/** Prepare exact DuckDB/ICU keys before opening a write transaction. IndexedDB
 * transactions cannot remain active across a Worker round trip. */
export async function prepareBrowserNoteCatalogSortKeys(database: IDBDatabase, changes: readonly NoteWrite[], runtime: NoteCatalogRuntime): Promise<void> {
  if (!runtime.prepareSortKeys) return;
  const affected = new Set<string>();
  const incoming = new Map(changes.map(change => [`${change.store}:${change.key}`, change]));
  const pageOf = (value: unknown): string | undefined => {
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    return typeof row.pageId === "string" ? row.pageId : typeof row.sourcePageId === "string" ? row.sourcePageId : undefined;
  };
  for (const change of changes) {
    if (["pages", "documents"].includes(change.store)) affected.add(change.key);
    if (change.store === "sources" || change.store === "links") {
      const nextPage = pageOf(change.value); if (nextPage) affected.add(nextPage);
      const old = await new Promise<unknown>((resolve, reject) => {
        const tx = database.transaction(change.store, "readonly"), request = tx.objectStore(change.store).get(change.key);
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      const oldPage = pageOf(old); if (oldPage) affected.add(oldPage);
    }
  }
  const names = ["pages", "sources", "links", "catalogHeaders"] as const;
  const tx = database.transaction([...names], "readonly");
  const done = new Promise<void>((resolve, reject) => {tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error);});
  const texts = new Set<string>(["独立笔记", "附属笔记"]);
  try {
    for (const pageId of affected) {
      const pageChange = incoming.get(`pages:${pageId}`), page = (pageChange?.value ?? await catalogRequest(tx.objectStore("pages").get(pageId))) as NotePage | undefined;
      const header = await catalogRequest(tx.objectStore("catalogHeaders").get(`page:${pageId}`)) as NoteCatalogHeader | undefined;
      if (!page && !header) continue;
      const sourceRows = page ? await catalogRequest(tx.objectStore("sources").index("pageId").getAll(pageId)) as NoteReadingSource[] : [];
      const linkRows = page ? await catalogRequest(tx.objectStore("links").index("sourcePageId").getAll(pageId)) as NoteLink[] : [];
      for (const change of changes.filter(value => (value.store === "sources" || value.store === "links") && pageOf(value.value) === pageId)) {
        const rows = change.store === "sources" ? sourceRows : linkRows;
        const index = rows.findIndex(row => String(row.id) === change.key);
        if (change.value === undefined) {if (index >= 0) rows.splice(index, 1);} else if (index >= 0) rows[index] = change.value as never; else rows.push(change.value as never);
      }
      if (page) texts.add(page.title);
      const labels = linkRows.filter(link => !["note_page", "reading_note", "claim"].includes(link.target.kind)).map(link => link.target.labelSnapshot).filter(Boolean);
      for (const label of labels) texts.add(label);
      const source = sourceRows[0];
      if (source) texts.add(source.source.sourceTitle);
      const document = incoming.get(`documents:${pageId}`);
      if (source && document?.value !== undefined) {
        const text = noteDocumentPlainText(decodeNoteDocument(document.value));
        texts.add(runtime.displayTitle(text, "", ""));
      }
      if (header) {texts.add(header.item.title); if (header.item.owner?.label) texts.add(header.item.owner.label); if (header.item.sourceLabel) texts.add(header.item.sourceLabel);}
    }
    await done;
  } catch (reason) {await done.catch(() => undefined); throw reason;}
  await runtime.prepareSortKeys([...texts]);
}

/** Keep no-op display projections off the multiEntry sorting index. Compare
 * text metadata independently of binary keys; authoring revisions/generation
 * are owned by the caller and must still advance for an actual body save. */
function sameHeader(before: NoteCatalogHeader | undefined, after: NoteCatalogHeader): boolean {
  if (!before) return false;
  const {orderKeys: oldKeys,...oldMetadata} = before;
  const {orderKeys: newKeys,...newMetadata} = after;
  return JSON.stringify(oldMetadata) === JSON.stringify(newMetadata)
    && oldKeys.length === newKeys.length && oldKeys.every(([bucket,key,id],index) => {
      const next = newKeys[index]!;
      return bucket === next[0] && id === next[2] && key.length === next[1].length
        && key.every((byte,offset) => byte === next[1][offset]);
    });
}

/** Canonical saves call this after CAS; backfill supplies current transaction
 * reads without changing canonical data. Every request uses that transaction.
 * Initialize the runtime first; no external I/O may occur between requests.
 * knownMissingBodies may only contain keys checked absent in this transaction;
 * it must never survive a transaction or replace ordinary-save reads. */
export async function applyBrowserNoteCatalogChanges(transaction: IDBTransaction, changes: readonly NoteWrite[], runtime: NoteCatalogRuntime,
  options: {readonly favoritePositions?: ReadonlyMap<string,number>;readonly knownMissingBodies?: ReadonlySet<string>} = {}): Promise<void> {
  const states = transaction.objectStore("catalogState");
  const current = await catalogRequest(states.get("current")) as BrowserCatalogState | undefined;
  let state: BrowserCatalogState = current ?? {generation: 0,nextOrdinal: 1,collationVersion: runtime.collationVersion,normalizationVersion: runtime.normalizationVersion,gramVersion: NOTE_SEARCH_GRAM_VERSION,searchReady: false};
  assertBrowserNoteCatalogProjectionVersion(state,runtime);
  const headers = transaction.objectStore("catalogHeaders"), bodies = transaction.objectStore("catalogBodies");
  const affected = new Set<string>();
  const sourceChanges = new Map<string, NoteWrite[]>(), linkChanges = new Map<string, NoteWrite[]>();
  const incoming = new Map(changes.map(change => [`${change.store}:${change.key}`, change]));
  const valueAfter = async <T>(store: "pages" | "sources" | "links" | "navigation", key: string): Promise<T | undefined> => {
    const found = incoming.get(`${store}:${key}`);
    return found ? found.value as T | undefined : catalogRequest(transaction.objectStore(store).get(key)) as Promise<T | undefined>;
  };
  for (const change of changes) {
    if (change.store === "pages" || change.store === "documents") affected.add(change.key);
    if (change.store === "sources" || change.store === "links") {
      const old = await catalogRequest(transaction.objectStore(change.store).get(change.key)) as NoteReadingSource | NoteLink | undefined;
      const pageId = (value: NoteReadingSource | NoteLink | undefined) => value && ("pageId" in value ? value.pageId : value.sourcePageId);
      for (const id of new Set([pageId(old), pageId(change.value as typeof old)])) if (id) {
        affected.add(id);
        const grouped = change.store === "sources" ? sourceChanges : linkChanges;
        grouped.set(id, [...grouped.get(id) ?? [],change]);
      }
    }
    if (change.store === "navigation" && change.key === "favoriteOrder") {
      const before = await catalogRequest(transaction.objectStore("navigation").get("favoriteOrder")) as string[] | undefined;
      for (const id of [...before ?? [],...change.value as string[] ?? []]) affected.add(id);
    }
  }
  const updateGrams = catalogPostingUpdater(transaction);
  const favoriteChange = incoming.get("navigation:favoriteOrder");
  const positions = favoriteChange ? new Map(((favoriteChange.value ?? []) as readonly string[]).map((id, index) => [id, index])) : options.favoritePositions;
  for (const pageId of affected) {
    const itemId = `page:${pageId}`;
    const previous = await catalogRequest(headers.get(itemId)) as NoteCatalogHeader | undefined;
    const page = await valueAfter<NotePage>("pages", pageId);
    if (!page) {
      if (previous) {
        const body = await catalogRequest(bodies.get(itemId)) as BrowserCatalogBody | undefined;
        await updateGrams(previous.ordinal * 2, new Set(body?.grams), new Set());
        await updateGrams(previous.ordinal * 2 + 1, noteSearchGrams(previous.metadataText), new Set());
        headers.delete(itemId); bodies.delete(itemId);
      }
      continue;
    }
    const sourceRows = await catalogRequest(transaction.objectStore("sources").index("pageId").getAll(pageId)) as NoteReadingSource[];
    const sourceMap = new Map(sourceRows.map(source => [String(source.id), source]));
    const linkRows = await catalogRequest(transaction.objectStore("links").index("sourcePageId").getAll(pageId)) as NoteLink[];
    const linkMap = new Map(linkRows.map(link => [String(link.id), link]));
    for (const change of [...sourceChanges.get(pageId) ?? [],...linkChanges.get(pageId) ?? []]) {
      if (change.store === "sources") {
        const source = change.value as NoteReadingSource | undefined;
        sourceMap.delete(change.key); if (source?.pageId === pageId) sourceMap.set(change.key, source);
      } else {
        const link = change.value as NoteLink | undefined;
        linkMap.delete(change.key); if (link?.sourcePageId === pageId) linkMap.set(change.key, link);
      }
    }
    if (sourceMap.size > 1) throw new NotesGatewayError("index_failed", "note_catalog_duplicate_source：同一笔记页面有多个阅读来源，请核对原始数据。");
    const ordinal = previous?.ordinal ?? state.nextOrdinal;
    if (!previous) state = {...state,nextOrdinal: ordinal + 1};
    const document = incoming.get(`documents:${pageId}`);
    const source = sourceMap.values().next().value;
    // Ordinary titles come from page metadata. Only reading titles need a
    // first-line cache in this indexed header. A later source attachment uses
    // the current persisted body projection, never a stale ordinary cache.
    let bodyFirstLine = source ? previous?.bodyFirstLine ?? "" : "";
    if (source && previous?.item.target.kind !== "reading" && document?.value === undefined) {
      const indexedBody = await catalogRequest(bodies.get(itemId)) as BrowserCatalogBody | undefined;
      if (indexedBody) bodyFirstLine = runtime.displayTitle(indexedBody.text,"","");
      else {
        state = invalidateCatalogScope(state,page.status);
      }
    }
    if (document?.value === undefined && (!previous || previous.item.status !== page.status)) {
      // Status moves can introduce an unindexed page before a committed range
      // cursor. A key-only proof keeps metadata-only saves free of body values.
      if (!previous || !await catalogRequest(bodies.getKey(itemId))) state = invalidateCatalogScope(state,page.status);
    }
    if (document) {
      const before = options.knownMissingBodies?.has(pageId) ? undefined
        : await catalogRequest(bodies.get(itemId)) as BrowserCatalogBody | undefined;
      if (document.value === undefined) {
        await updateGrams(ordinal * 2, new Set(before?.grams), new Set()); bodies.delete(itemId); bodyFirstLine = "";
        state = invalidateCatalogScope(state,page.status);
      } else {
        const text = noteDocumentPlainText(decodeNoteDocument(document.value));
        const foldedText = runtime.fold(text), grams = noteSearchGrams(foldedText);
        bodyFirstLine = source ? runtime.displayTitle(text, "", "") : "";
        await updateGrams(ordinal * 2, new Set(before?.grams), grams);
        bodies.put({text,foldedText,grams: [...grams]} satisfies BrowserCatalogBody, itemId);
      }
    }
    const favoritePosition = positions ? positions.get(pageId) : previous?.item.favoritePosition;
    const header = projectNoteCatalogHeader({page,...(source ? {source} : {}),links: [...linkMap.values()],bodyFirstLine,ordinal,
      ...(favoritePosition === undefined ? {} : {favoritePosition})}, runtime);
    await updateGrams(ordinal * 2 + 1, noteSearchGrams(previous?.metadataText ?? ""), noteSearchGrams(header.metadataText));
    if (!sameHeader(previous,header)) headers.put(header);
  }
  updateGrams.flush();
  if (affected.size || !current) states.put({...state,generation: state.generation + 1}, "current");
}
