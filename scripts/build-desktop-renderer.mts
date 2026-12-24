import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilerExecutable} from './typescript-compiler.mts';
import {prepareNoteQuery} from './prepare-note-query.mts';

prepareNoteQuery();

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, '.tmp/desktop-renderer');
const metadata: unknown = JSON.parse(await readFile(path.join(root, 'apps/web/package.json'), 'utf8'));
if (metadata === null || typeof metadata !== 'object' || !('version' in metadata) || typeof metadata.version !== 'string') throw new Error('WEB_PACKAGE_VERSION_INVALID');
execFileSync(compilerExecutable(), ['-b', 'apps/web/tsconfig.json', '--pretty', 'false'], {cwd: root, stdio: 'inherit'});
execFileSync(process.execPath, ['apps/web/node_modules/vite/bin/vite.js', 'build', 'apps/web', '--outDir', '../../.tmp/desktop-renderer', '--emptyOutDir'],
  {cwd: root, stdio: 'inherit', env: {...process.env, npm_package_version: metadata.version}});
// Offline dictionaries (ecdict-v*) are downloaded on demand into the user data
// directory rather than bundled inside the desktop renderer or DMG installer.
const dictionaryOutput = path.join(output, 'dictionary');
try {
  for (const entry of await readdir(dictionaryOutput)) {
    if (/^ecdict-v\d+/u.test(entry)) {
      await rm(path.join(dictionaryOutput, entry), {recursive: true, force: true});
    }
  }
} catch {}
const entries = ['src/main.selected.tsx', 'src/app/WorkbenchApp.tsx', 'src/app/ProductionWorkbenchRoot.tsx'];
const sourceHashes: Record<string, string> = {};
for (const entry of entries) sourceHashes[entry] = createHash('sha256').update(await readFile(path.join(root, 'apps/web', entry))).digest('hex');
await mkdir(output, {recursive: true});
await writeFile(path.join(output, 'source-receipt.json'), JSON.stringify({
  sourceHashes, productionTree: 'ProductionWorkbenchRoot > WorkbenchApp',
  source: 'current-worktree', runtimeMode: 'startup-selected-platform',
  pending: [
    'browser-note-query-packaged-cold-install',
    'browser-note-query-other-platforms',
    'browser-note-query-large-index-performance',
  ],
}, null, 2) + '\n');
console.log(`Migrated production Workbench prepared at ${output}`);
