import {createHash} from 'node:crypto';
import {copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WASM_FILENAME = 'icu_collator.wasm';

/** Stage the self-contained ICU4X WASM sort-key binary for the Web runtime and
 * purge any legacy DuckDB-WASM files from the generated directory. */
export function prepareNoteQuery() {
  const source = path.join(root, 'services/core/src/notes/catalog', WASM_FILENAME);
  const bytes = readFileSync(source);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const output = path.join(root, 'apps/web/src/.generated/note-query');
  mkdirSync(output, {recursive: true});
  for (const existing of readdirSync(output)) {
    if (existing !== WASM_FILENAME && existing !== 'receipt.json') {
      rmSync(path.join(output, existing), {recursive: true, force: true});
    }
  }
  copyFileSync(source, path.join(output, WASM_FILENAME));
  writeFileSync(
    path.join(output, 'receipt.json'),
    JSON.stringify({
      formatVersion: 2,
      engine: 'icu4x-wasm',
      version: 'icu4x-2.4.1/zh-CN/kn-primary/v1',
      hashes: {[WASM_FILENAME]: sha256},
      files: [WASM_FILENAME],
    }, null, 2) + '\n',
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) prepareNoteQuery();
