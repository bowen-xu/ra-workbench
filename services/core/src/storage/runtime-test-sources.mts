import assert from 'node:assert/strict';
import {lstat, realpath} from 'node:fs/promises';
import path from 'node:path';
import type {AppStore} from './app-store.mts';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import {NativePreviewService} from '../runtime-plugins/native/index.mts';
import {testRepositoryRoot} from '../runtime/test-repository.mts';
/** Original opt-in compiled package fixture; no default package or real data lookup. */
async function selectedDirectory(variable: string): Promise<string | undefined> {
  const selected = process.env[variable]; if (selected === undefined) return undefined;
  assert.ok((await lstat(selected)).isDirectory(), 'native test packages require a real directory');
  const directory = await realpath(selected);
  const temporary = await realpath(path.join(testRepositoryRoot(), '.tmp'));
  const relative = path.relative(temporary, directory);
  assert.ok(relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  return directory;
}
async function selectedPackage(catalog: RuntimePluginCatalog, role: 'project' | 'source'): Promise<string> {
  const listing = await catalog.discover(); const matches = listing.packages.filter(item => isJsonObject(item.manifest) && isJsonObject(item.manifest.native) && item.manifest.native.role === role);
  const [matched] = matches; assert.ok(matched && matches.length === 1, 'the selected canonical native package must be unique'); return matched.packageKey;
}
export async function attach(original: AppStore): Promise<AppStore> {
  let store = original;
  const writing = await selectedDirectory('RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES');
  if (writing) {
    const catalog = new RuntimePluginCatalog(writing); const packageKey = await selectedPackage(catalog, 'project');
    const {Binding} = await import('../runtime-plugins/project-files/context.mts');
    store = store.withNativeWritingContext(new Binding(new NativePreviewService(catalog), catalog, packageKey));
  }
  const literature = await selectedDirectory('RESEARCH_ASSISTANT_TEST_LITERATURE_PACKAGE');
  if (literature) {
    const catalog = new RuntimePluginCatalog(path.dirname(literature)); const packageKey = await selectedPackage(catalog, 'source');
    store = store.withNativeNoteTrace({service: new LiteratureTraceService(catalog), packageKey});
  }
  return store;
}
