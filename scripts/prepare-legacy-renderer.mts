import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, '.tmp/stages-1-2/original/ra-workbench');
const revision = 'c54f79601cc6bd5fb778b939535a4ef95dd32d70';
const actual = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: source, encoding: 'utf8'}).trim();
if (actual !== revision) throw new Error(`LEGACY_RENDERER_REVISION_MISMATCH: ${actual}`);
execFileSync('git', ['diff', '--quiet', 'HEAD', '--', 'apps/web'], {cwd: source});
const output = path.join(root, '.tmp/stages-1-2/renderer');
const metadata = JSON.parse(await readFile(path.join(source, 'apps/web/package.json'), 'utf8')) as {version: string};
execFileSync(process.execPath, ['scripts/prepare-note-query.mjs'], {cwd: source, stdio: 'inherit'});
execFileSync(process.execPath, ['apps/web/node_modules/vite/bin/vite.js', 'build', 'apps/web',
  '--outDir', '../../.tmp/electron-renderer', '--emptyOutDir'], {cwd: source, stdio: 'inherit',
    env: {...process.env, npm_package_version: metadata.version}});
await rm(output, {recursive: true, force: true});
await cp(path.join(source, '.tmp/electron-renderer'), output, {recursive: true});
const entries = ['src/main.selected.tsx', 'src/app/WorkbenchApp.tsx', 'src/app/ProductionWorkbenchRoot.tsx'];
const sourceHashes: Record<string, string> = {};
for (const entry of entries) {
  sourceHashes[entry] = createHash('sha256').update(await readFile(path.join(source, 'apps/web', entry))).digest('hex');
}
await writeFile(path.join(output, 'source-receipt.json'), JSON.stringify({
  revision, sourceHashes, productionTree: 'ProductionWorkbenchRoot > WorkbenchApp',
  runtimeMode: 'original-browser-adapters', data: 'isolated-development-profile',
  desktopBridge: 'finite-ping-and-status-validation',
  retainedQueryKernel: 'archived-sdk-wasm-reference',
}, null, 2) + '\n');
console.log(`Original production Workbench prepared at ${output}`);
