import {createHash} from 'node:crypto';
import {copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const files = [
  'duckdb-browser-blocking.mjs', 'duckdb-mvp.wasm', 'duckdb-eh.wasm',
  'duckdb-browser-mvp.worker.js', 'duckdb-browser-eh.worker.js',
  'icu.duckdb_extension.wasm',
] as const;

function browserModuleFiles(source: string): string[] {
  return readdirSync(source).filter(file => /^(?:duckdb-browser-blocking|Arrow\.dom|rolldown-runtime)[^/]*\.m?js$/u.test(file)).sort();
}

/** Stage the pinned browser DuckDB/ICU assets consumed by the Web runtime. */
export function prepareNoteQuery() {
  const source = path.join(root, '.dependencies/query-validation');
  const installation = JSON.parse(readFileSync(path.join(source, 'installation.json'), 'utf8')) as {
    version: string; hashes: Record<string, string>;
  };
  if (installation.version !== '1.32.0') throw new Error('note_query_browser_version_mismatch');
  const output = path.join(root, 'apps/web/src/.generated/note-query');
  mkdirSync(output, {recursive: true});
  const allFiles = [...files, ...browserModuleFiles(source)];
  for (const file of allFiles) {
    const bytes = readFileSync(path.join(source, file));
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (installation.hashes[file] !== undefined && actual !== installation.hashes[file]) throw new Error('note_query_browser_artifact_changed: ' + file);
    copyFileSync(path.join(source, file), path.join(output, file));
  }
  writeFileSync(path.join(output, 'receipt.json'), JSON.stringify({formatVersion: 1, ...installation, files: allFiles}, null, 2) + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) prepareNoteQuery();
