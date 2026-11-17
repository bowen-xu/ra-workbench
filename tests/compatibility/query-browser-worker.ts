interface ResultColumn {get(index: number): unknown}
interface QueryResult {getChild(name: string): ResultColumn | null}
interface BrowserConnection {
  query(sql: string): QueryResult;
  prepare(sql: string): {query(text: string): QueryResult; close(): void};
  close(): void;
}
interface BrowserEngine {instantiate(progress: () => void): Promise<void>; connect(): BrowserConnection}
interface BrowserDuckDb {
  createDuckDB(bundles: unknown, logger: unknown, runtime: unknown): Promise<BrowserEngine>;
  VoidLogger: new () => unknown;
  BROWSER_RUNTIME: unknown;
}

function engineNamespace(value: unknown): BrowserDuckDb {
  if (!value || typeof value !== 'object' || !('createDuckDB' in value)
    || typeof value.createDuckDB !== 'function' || !('VoidLogger' in value)
    || typeof value.VoidLogger !== 'function' || !('BROWSER_RUNTIME' in value)) {
    throw new Error('QUERY_BROWSER_ENGINE_INVALID');
  }
  return value as BrowserDuckDb;
}

async function verify(): Promise<unknown> {
  const file = (name: string) => new URL('./' + name, import.meta.url).href;
  const db = engineNamespace(await import(file('duckdb-browser-blocking.mjs')));
  const engine = await db.createDuckDB({
    mvp: {mainModule: file('duckdb-mvp.wasm'), mainWorker: file('duckdb-browser-mvp.worker.js')},
    eh: {mainModule: file('duckdb-eh.wasm'), mainWorker: file('duckdb-browser-eh.worker.js')},
  }, new db.VoidLogger(), db.BROWSER_RUNTIME);
  await engine.instantiate(() => {});
  const connection = engine.connect();
  const extension = file('icu.duckdb_extension.wasm');
  connection.query(`LOAD '${extension}'`);
  const statement = connection.prepare("select icu_sort_key(?, 'zh-CN-u-kn-true-ks-level1') as k");
  try {
    const fixture: unknown = await (await fetch(file('node-keys.json'))).json();
    if (!fixture || typeof fixture !== 'object' || !('keys' in fixture) || !Array.isArray(fixture.keys)) {
      throw new Error('QUERY_BROWSER_VECTOR_INVALID');
    }
    for (const row of fixture.keys as unknown[]) {
      if (!row || typeof row !== 'object' || !('text' in row) || typeof row.text !== 'string'
        || !('hex' in row) || typeof row.hex !== 'string') throw new Error('QUERY_BROWSER_VECTOR_INVALID');
      const hex = statement.query(row.text).getChild('k')?.get(0);
      if (hex !== row.hex.toUpperCase()) throw new Error(`QUERY_BROWSER_KEY_MISMATCH: ${row.text}`);
    }
    const indexedModule: unknown = await import(file('query-indexeddb-contract.mjs'));
    if (!indexedModule || typeof indexedModule !== 'object' || !('runQueryIndexedDbContract' in indexedModule)
      || typeof indexedModule.runQueryIndexedDbContract !== 'function') throw new Error('QUERY_INDEXEDDB_MODULE_INVALID');
    const indexedDb: unknown = await indexedModule.runQueryIndexedDbContract(fixture);
    return {status: 'passed', count: fixture.keys.length, nodeWebBytesEqual: true, indexedDb};
  } finally {
    statement.close();
    connection.close();
  }
}

void verify().then(result => self.postMessage(result)).catch(error => {
  self.postMessage({status: 'failed', message: error instanceof Error ? error.message : 'QUERY_BROWSER_FAILED'});
});
export {};
