// The combined plugin preview as its dev server gives it to a browser: two
// synthetic plugins on one page with the Workbench's own sources, each from
// its source tree. What a browser then does with that page is looked at by
// hand in the preview.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {startCombinedPreview, type CombinedPreview, type PreviewPlugin} from './plugin-combined-preview.mts';

const workbench = path.resolve(import.meta.dirname, '..');
/** A plugin as this page needs it and nothing more: an activation entry and a
 * declaration. Its content is not run here. */
async function samplePlugin(id: string): Promise<PreviewPlugin> {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workbench-combined-plugin-'));
  await mkdir(path.join(directory, 'src', 'public'), {recursive: true});
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({name: `@research-assistant/${id}-plugin`, version: '0.1.0', private: true, type: 'module'}));
  await writeFile(path.join(directory, 'src', 'index.ts'), 'export function activate() {return {dispose() {}};}\n');
  await writeFile(path.join(directory, 'src', 'public', 'manifest.ts'), `export const sampleManifest = {id: ${JSON.stringify(id)}, apiVersion: 1};\n`);
  return {directory: await fs.realpath(directory), name: `@research-assistant/${id}-plugin`, version: '0.1.0'};
}
const text = async (url: string): Promise<string> => {
  const response: Response = await fetch(url);
  assert.equal(response.status, 200, url);
  return response.text();
};

const made: string[] = [];
let preview: CombinedPreview | undefined;
let checks = 0;
try {
  const plugins = [await samplePlugin('one'), await samplePlugin('two')];
  for (const plugin of plugins) made.push(plugin.directory);
  // The first bundle of every dependency is not what this check reads.
  preview = await startCombinedPreview({plugins, optimizeDependencies: false});
  made.push(preview.directory);
  assert.equal(preview.url, `http://127.0.0.1:${preview.server.config.server.port}/`); checks++;
  // The address of the Workbench's own page serves this page instead, with
  // the client that carries hot updates.
  const page = await text(preview.url); checks++;
  assert.match(page, /<script type="module" src="\/@fs[^"]+\/main\.tsx">/u); checks++;
  assert.match(page, /<title>Workbench preview · @research-assistant\/one-plugin \+ @research-assistant\/two-plugin<\/title>/u); checks++;
  assert.match(page, /\/@vite\/client/u); checks++;
  const main = await text(`${preview.url}@fs${preview.directory}/main.tsx`); checks++;
  for (const plugin of plugins) {
    assert.ok(main.includes(`/@fs${plugin.directory}/src/index.ts`), 'the activation entry of ' + plugin.name); checks++;
    assert.ok(main.includes(`/@fs${plugin.directory}/src/public/manifest.ts`), 'the declaration of ' + plugin.name); checks++;
    const entry: Response = await fetch(`${preview.url}@fs${plugin.directory}/src/index.ts`);
    assert.equal(entry.status, 200, 'the dev server reads ' + plugin.directory); checks++;
    assert.ok((await entry.text()).includes('activate')); checks++;
  }
  // The Workbench is served from its sources, not from a published package.
  // The page's module addresses them from the Workbench's web root.
  const source = (file: string): string => `/src/${file}`;
  assert.ok(main.includes(`import { PreviewWorkbench } from "${source('app/previews/PreviewWorkbench.tsx')}"`), 'the page takes the Workbench from its source'); checks++;
  assert.ok(!main.includes('artifacts/preview-host'), 'no published host is involved'); checks++;
  assert.ok(main.includes(`${source('core/styles/tailwind.css')}`), 'the tailwind stylesheet'); checks++;
  assert.ok(main.includes(`${source('core/styles.css')}`), 'the global stylesheet'); checks++;
  assert.ok((await text(`${preview.url}src/core/styles/tailwind.css`)).includes('@layer utilities'), 'tailwind utilities are compiled'); checks++;
  assert.ok((await text(`${preview.url}@fs${path.join(workbench, 'apps/web/src/app/previews/PreviewWorkbench.tsx')}`)).includes('createRuntimePluginWorkbench')); checks++;
  assert.ok((await text(`${preview.url}src/app/previews/PreviewWorkbench.tsx`)).includes('createRuntimePluginWorkbench'), 'the Workbench source as the page imports it'); checks++;
  // The SDK the page and the plugins share is resolved from the Workbench.
  assert.match(main, /@research-assistant\/workbench-sdk/u); checks++;
  // A file outside the Workbench and every plugin is not served.
  const outside = await fs.mkdtemp(path.join(tmpdir(), 'workbench-combined-outside-'));
  made.push(outside);
  await writeFile(path.join(outside, 'secret.ts'), 'export const hidden = 1;\n');
  assert.equal((await fetch(`${preview.url}@fs${outside}/secret.ts`)).status, 403); checks++;
  console.log(JSON.stringify({status: 'passed', plugins: plugins.map(plugin => plugin.name), checks, url: preview.url}));
} catch (cause) {
  console.error(cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
} finally {
  await preview?.server.close().catch(() => undefined);
  for (const directory of made) await rm(directory, {recursive: true, force: true});
}
// A dev server that has transformed a module leaves its process to Vite's
// transformer after it is closed; the check ends itself.
process.exit(process.exitCode ?? 0);
