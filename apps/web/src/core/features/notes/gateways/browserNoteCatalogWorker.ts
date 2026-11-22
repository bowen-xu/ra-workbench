
interface QueryResult {getChild(name: string): {get(index: number): unknown} | null}
interface BrowserConnection {
  query(sql: string): QueryResult;
  prepare(sql: string): {query(text: string): QueryResult; close(): void};
  close(): void;
}
interface BrowserEngine {instantiate(progress: () => void): Promise<void>; connect(): BrowserConnection; reset(): void}
interface BrowserDuckDb {
  createDuckDB(bundles: unknown, logger: unknown, runtime: unknown): Promise<BrowserEngine>;
  VoidLogger: new () => unknown;
  BROWSER_RUNTIME: unknown;
}
function createCollation(connection: BrowserConnection): {sortKey(text: string): Uint8Array; close(): void} {
  const version = connection.query("select version() as version").getChild("version")?.get(0);
  if (version !== "v1.4.3") throw new Error("note_catalog_collation_unavailable：排序引擎版本不匹配。");
  const statement = connection.prepare("select icu_sort_key(?, 'zh-CN-u-kn-true-ks-level1') as sort_key");
  return {sortKey(text) {
    const hex = statement.query(text).getChild("sort_key")?.get(0);
    if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9A-F]*$/u.test(hex)) throw new Error("note_catalog_collation_unavailable：排序引擎返回无效键。");
    const key = new Uint8Array(hex.length / 2);
    for (let index = 0; index < key.length; index += 1) key[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    return key;
  }, close: () => statement.close()};
}
interface Request {readonly id: number; readonly kind: "sortKey"; readonly text: string}
const asset = (name: string) => new URL(`../../../../.generated/note-query/${name}`, import.meta.url).href;
let ready: Promise<{engine: BrowserEngine; connection: BrowserConnection; close: () => void}> | undefined;

async function open() {
  if (ready) return ready;
  ready = (async () => {
    const module = await import(/* @vite-ignore */ asset("duckdb-browser-blocking.mjs")) as unknown as BrowserDuckDb;
    const engine = await module.createDuckDB({
      mvp: {mainModule: asset("duckdb-mvp.wasm"), mainWorker: asset("duckdb-browser-mvp.worker.js")},
      eh: {mainModule: asset("duckdb-eh.wasm"), mainWorker: asset("duckdb-browser-eh.worker.js")},
    }, new module.VoidLogger(), module.BROWSER_RUNTIME);
    let connection: BrowserConnection | undefined;
    let collation: ReturnType<typeof createCollation> | undefined;
    try {
      await engine.instantiate(() => {});
      connection = engine.connect();
      connection.query(`LOAD '${asset("icu.duckdb_extension.wasm")}'`);
      collation = createCollation(connection);
      return {engine, connection, close: () => {collation?.close(); connection?.close(); engine.reset();}};
    } catch (cause) {
      try {collation?.close();} catch { /* preserve initialization cause */}
      try {connection?.close();} catch { /* preserve initialization cause */}
      try {engine.reset();} catch { /* preserve initialization cause */}
      throw cause;
    }
  })();
  return ready;
}

self.onmessage = (event: MessageEvent<Request>) => {
  void (async () => {
    try {
      const runtime = await open();
      const collation = createCollation(runtime.connection);
      try {
        const key = collation.sortKey(event.data.text), transferable = key.slice();
        const send = self.postMessage as unknown as (message: unknown, transfer?: readonly Transferable[]) => void;
        send({id: event.data.id, ok: true, key: transferable}, [transferable.buffer as unknown as Transferable]);
      } finally {collation.close();}
    } catch (cause) {
      self.postMessage({id: event.data.id, ok: false, message: cause instanceof Error ? cause.message : String(cause)});
    }
  })();
};
