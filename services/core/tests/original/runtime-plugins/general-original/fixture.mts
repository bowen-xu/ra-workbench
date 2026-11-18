/** Complete original runtime_plugins/tests.rs package/manifest/fixture helpers. */
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog, RuntimePluginError} from '../../../../src/runtime-plugins/index.mts';
export {RuntimePluginCatalog, RuntimePluginError};
export class TempDir implements AsyncDisposable {
  private constructor(readonly path: string) {}
  static async new(): Promise<TempDir> {return new TempDir(await mkdtemp(join(tmpdir(), 'runtime-plugins-original-')));}
  async [Symbol.asyncDispose](): Promise<void> {await rm(this.path, {recursive: true, force: true});}
}
export function manifest(directory: string, value: JsonValue): Promise<void> {return writeFile(join(directory, 'manifest.json'), encodeCanonicalJsonValue(value));}
export async function package_(root: string, name: string): Promise<string> {
  const directory = join(root, name); await mkdir(join(directory, 'assets'), {recursive: true}); await writeFile(join(directory, 'index.js'), "import './assets/chunk.js';");
  await writeFile(join(directory, 'assets/chunk.js'), 'export const ready = true;'); await writeFile(join(directory, 'assets/style.css'), '.notes { display: grid; }');
  await manifest(directory, {entry: 'index.js', styles: ['assets/style.css']}); return directory;
}
export async function fixture() {
  const root = await TempDir.new(), directory = await package_(root.path, 'notes'), catalog = new RuntimePluginCatalog(root.path), key = (await catalog.discover()).packages[0]?.packageKey; assert.ok(key);
  return {root, directory, catalog, key, async [Symbol.asyncDispose]() {await root[Symbol.asyncDispose]();}};
}
export async function failure(operation: Promise<unknown>, code?: string): Promise<RuntimePluginError> {try {await operation;} catch (error) {assert.ok(error instanceof RuntimePluginError); if (code !== undefined) assert.equal(error.code, code); return error;} return assert.fail('original operation must fail');}
export async function exists(path: string): Promise<boolean> {try {await access(path); return true;} catch {return false;}}
