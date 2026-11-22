import {createHash} from 'node:crypto';
import {copyFile, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = process.argv[2];
if (!source) throw new Error('QUERY_VALIDATION_SOURCE_REQUIRED');
const resolver = createRequire(path.resolve(source, 'package.json'));
const distribution = path.dirname(resolver.resolve('@duckdb/duckdb-wasm'));
const metadata: unknown = JSON.parse(await readFile(path.join(distribution, '../package.json'), 'utf8'));
if (!metadata || typeof metadata !== 'object' || !('version' in metadata) || metadata.version !== '1.32.0') {
  throw new Error('QUERY_VALIDATION_VERSION_MISMATCH');
}
const directory = path.join(root, '.dependencies/query-validation');
await mkdir(directory, {recursive: true});
const hashes: Record<string, string> = {};
async function copyInput(file: string, name: string): Promise<void> {
  hashes[name] = createHash('sha256').update(await readFile(file)).digest('hex');
  await copyFile(file, path.join(directory, name));
}
for (const name of ['duckdb-browser-blocking.mjs', 'duckdb-mvp.wasm', 'duckdb-eh.wasm',
  'duckdb-browser-mvp.worker.js', 'duckdb-browser-eh.worker.js']) {
  await copyInput(path.join(distribution, name), name);
}
await copyInput(path.resolve(source, '.tmp/stages-1-2/query/duckdb/icu.duckdb_extension.wasm'),
  'icu.duckdb_extension.wasm');
if (hashes['icu.duckdb_extension.wasm'] !== 'c152a87bf98d792ad64ef0b7bf2df89ab06ace37f49edd00b378da6163e8b38c') {
  throw new Error('QUERY_VALIDATION_EXTENSION_HASH_MISMATCH');
}
await copyInput(path.resolve(source, '.tmp/stages-1-2/query/duckdb-keys.json'), 'node-keys.json');
await copyInput(path.resolve(source, '.tmp/stages-1-2/query/browser-tests/query-indexeddb-contract.mjs'),
  'query-indexeddb-contract.mjs');
// The published ESM entry externalizes Arrow. Bundle its public dependency graph
// into the dedicated worker fixture so it can run without worker import maps.
await build({configFile: false, publicDir: false, logLevel: 'warn', build: {
  outDir: directory, emptyOutDir: false, minify: false,
  lib: {entry: path.join(distribution, 'duckdb-browser-blocking.mjs'), formats: ['es'],
    fileName: () => 'duckdb-browser-blocking.mjs'},
}});
hashes['duckdb-browser-blocking.mjs'] = createHash('sha256')
  .update(await readFile(path.join(directory, 'duckdb-browser-blocking.mjs'))).digest('hex');
for (const name of await readdir(directory)) {
  if (/^(?:duckdb-browser-blocking|Arrow\.dom|rolldown-runtime)[^/]*\.m?js$/u.test(name)) {
    hashes[name] = createHash('sha256').update(await readFile(path.join(directory, name))).digest('hex');
  }
}
await writeFile(path.join(directory, 'installation.json'), JSON.stringify({version: '1.32.0', hashes}, null, 2) + '\n');
