import {openIndexedDatabase, configureBrowserNotesDatabase} from "../../apps/web/src/core/features/notes/gateways/browserNotesDatabase";
import {browserNotesGateway as gateway} from "../../apps/web/src/core/features/notes/gateways/browserNotesGateway";
import {selectAppStorage} from "../../apps/web/src/core/runtime/appStorage";
import {createNoteDocumentFromText, noteBlockId, notePageId} from "@research-assistant/core/notes";

type FixtureStorage = Storage & {readonly token: string};
type BenchmarkApi = {
  initializeFixture(round: number, rows: number): Promise<void>;
  measureFixture(): Promise<Record<string, unknown>>;
  cleanupFixture(): Promise<void>;
};

let databaseName = "";
const opened: IDBDatabase[] = [];
let transactions = 0;
let documentReads = 0;
const originalTransaction = IDBDatabase.prototype.transaction;
IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase["transaction"]>) {
  transactions++;
  return originalTransaction.apply(this, args);
};
const originalGet = IDBObjectStore.prototype.get;
IDBObjectStore.prototype.get = function (...args: Parameters<IDBObjectStore["get"]>) {
  if (this.name === "documents") documentReads++;
  return originalGet.apply(this, args);
};

function storage(token: string): FixtureStorage {
  const values = new Map<string, string>([["research-assistant.notes.v1.indexeddb", token]]);
  return {
    token,
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
    clear: () => { values.clear(); },
  };
}

configureBrowserNotesDatabase(async name => {
  const database = await openIndexedDatabase(name);
  opened.push(database as unknown as IDBDatabase);
  return database;
});

const api: BenchmarkApi = {
  async initializeFixture(round, rows) {
    const token = crypto.randomUUID();
    databaseName = `research-assistant.notes.${token}`;
    selectAppStorage(storage(token));
    const database = await openIndexedDatabase(databaseName);
    opened.push(database as unknown as IDBDatabase);
    const changes: {store: "pages" | "documents" | "navigation"; key: string; value: unknown}[] = [];
    for (let index = 0; index < rows; index++) {
      const id = notePageId(`page-${String(index).padStart(6, "0")}`);
      const page = {id, title: `Synthetic note ${index}`, position: index, status: "active" as const, isFavorite: false,
        revision: 0, schemaVersion: 1, projectIds: [], tagIds: [], createdAt: "2026-11-17T00:00:00Z", updatedAt: "2026-11-17T00:00:00Z"};
      let block = 0;
      const body = `Owned research evidence 中文记录 ${index}.\nneedle content retained for indexing.\nA second paragraph gives an independent source.`;
      const document = createNoteDocumentFromText(id, body, () => noteBlockId(`${id}-block-${block++}`));
      changes.push({store: "pages", key: id, value: page}, {store: "documents", key: id, value: document});
    }
    changes.push({store: "navigation", key: "import", value: {ready: true, fingerprint: null}});
    await database.commit(0, changes);
    database.close?.();
    transactions = 0;
    documentReads = 0;
    document.getElementById("state")!.textContent = `Prepared synthetic round ${round}`;
  },
  async measureFixture() {
    const started = performance.now();
    const metadataStarted = performance.now();
    const metadata = await gateway.pageCatalog.queryNotePageCatalog({category: "all", view: "recent",
      sort: {field: "title", direction: "ascending"}, limit: 50});
    const metadataMs = performance.now() - metadataStarted;
    const coldStarted = performance.now();
    const cold = await gateway.searchNotes({search: "needle", objectKinds: ["note_page"], status: "active", limit: 500});
    const coldSearchMs = performance.now() - coldStarted;
    const coldTransactions = transactions;
    const coldDocumentReads = documentReads;
    transactions = 0;
    documentReads = 0;
    const hotStarted = performance.now();
    const hot = await gateway.searchNotes({search: "needle", objectKinds: ["note_page"], status: "active", limit: 500});
    const hotSearchMs = performance.now() - hotStarted;
    const signature = JSON.stringify(cold.items.map(item => [item.objectId, item.objectKind]));
    if (metadata.items.length !== 50 || cold.items.length !== 500 || hot.items.length !== 500 || cold.indexState !== "ready" || hot.indexState !== "ready") {
      throw new Error("BROWSER_CATALOG_PERFORMANCE_RESULT_INVALID");
    }
    if (signature !== JSON.stringify(hot.items.map(item => [item.objectId, item.objectKind]))) throw new Error("BROWSER_CATALOG_HOT_RESULT_DIFFERS");
    return {metadataMs, coldSearchMs, hotSearchMs, totalMeasuredMs: performance.now() - started,
      coldTransactions, coldDocumentReads, hotTransactions: transactions, hotDocumentReads: documentReads,
      resultCount: cold.items.length, resultSha256: await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature)).then(bytes =>
        Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join(""))};
  },
  async cleanupFixture() {
    for (const database of opened.splice(0)) database.close();
    if (databaseName === "") return;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(databaseName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("BROWSER_CATALOG_PERFORMANCE_DELETE_BLOCKED"));
    });
    databaseName = "";
  },
};

Object.assign(globalThis, api, {benchmarkLoaded: true});
