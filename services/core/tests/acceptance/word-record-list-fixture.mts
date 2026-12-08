/** Real AppStore and one actual candidate package. Only the isolated Core
 * build may bypass the unpublished file-result admission gate. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {decodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {listHistoricalWordExplanations} from './word-record-list-legacy.mts';

export const ATTACHMENT = 'f4100000-0000-4000-8000-000000000001';
const ITEM = 'f4100000-0000-4000-8000-000000000002', at = '2026-12-08T00:00:00.000Z';
const content = Buffer.from('Synthetic metadata bytes; no PDF parsing or model request.');
export const HASH = createHash('sha256').update(content).digest('hex');
export type Encoding = 'UTF-8' | 'UTF-16le' | 'UTF-16be';
export async function database<T>(store: AppStore, use: (connection: Connection) => Promise<T>): Promise<T> {
  const guard = await store.connection(); try {return await use(guard.raw);} finally {await guard.close();}
}

export async function createWordProfile(candidate: string, scenarioFile: string, encoding: Encoding) {
  const scenario = decodeJsonValue(await readFile(await realpath(scenarioFile)));
  assert.ok(isJsonObject(scenario) && scenario.schemaVersion === 1n && isJsonObject(scenario.record)
    && typeof scenario.capability === 'string' && typeof scenario.operation === 'string' && isJsonObject(scenario.fileResult));
  const recordTemplate = scenario.record, capability = scenario.capability, operation = scenario.operation;
  const source = await realpath(candidate), manifest = decodeJsonValue(await readFile(path.join(source, 'manifest.json')));
  assert.ok(isJsonObject(manifest) && isJsonObject(manifest.data));
  assert.ok(typeof manifest.id === 'string');
  assert.deepEqual(manifest.data.fileResults, [scenario.fileResult]);
  assert.equal(scenario.fileResult.capability, scenario.capability);
  assert.equal(scenario.fileResult.operation, scenario.operation);
  const root = await mkdtemp(path.join(tmpdir(), 'ra-word-record-list-')), packages = path.join(root, 'packages');
  await mkdir(packages); await cp(source, path.join(packages, 'literature'), {recursive: true, dereference: false});
  return {root, packages, encoding, pluginId: manifest.id, recordTemplate, capability, operation, paths: {dataDirectory: path.join(root, 'data'), agentConfigurationDirectory: path.join(root, 'configuration')}};
}
export type WordProfile = Awaited<ReturnType<typeof createWordProfile>>;

export async function openWordRuntime(profile: WordProfile) {
  const projection = await openNoteProjectionRuntime(), catalog = new RuntimePluginCatalog(profile.packages), service = new PluginDataService(catalog);
  let store: AppStore | undefined;
  try {
    const selection = await catalog.discoverSelection(); assert.equal(selection.complete, true);
    const listing = selection.listing; assert.equal(listing.packages.length, 1);
    const selected = listing.packages[0]; assert.ok(selected);
    const data = await service.declaration(selected.packageKey); assert.ok(data, 'isolated gate opt-in required; normal product must still reject');
    const ports = sources(), factory = ports.sqlConnectionFactory; assert.ok(factory);
    store = await AppStore.openWithPaths(profile.paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {
      ...ports, noteProjectionRuntime: projection, pluginData: [data], pluginDataSelectionComplete: selection.complete,
      sqlConnectionFactory: async (filename, options) => {
        const connection = await factory(filename, options);
        try {await connection.exec(`pragma encoding='${profile.encoding}'`); return connection;}
        catch (cause) {await connection.close(); throw cause;}
      },
    }));
    const ownedStore = store; service.attach(ownedStore);
    const schema = ownedStore.pluginSchema(profile.pluginId); assert.equal(schema?.kind, 'ready');
    assert.equal(ownedStore.pluginDataPackageKey(profile.pluginId), selected.packageKey);
    const encoding = (await database(ownedStore, db => db.get('pragma encoding')))?.encoding;
    assert.ok(typeof encoding === 'string'); assert.equal(encoding.toLowerCase(), profile.encoding.toLowerCase());
    let closed = false;
    const close = async () => {
      if (closed) return;
      await service.shutdown(); await ownedStore.sharedAgentConnection().close();
      await catalog[Symbol.asyncDispose](); projection.close(); closed = true;
    };
    return {store: ownedStore, service, packageKey: selected.packageKey, close,
      record: (id = 'word'): JsonValue => ({...profile.recordTemplate, id, attachmentId: ATTACHMENT, contentSha256: HASH}),
      old: (attachment = ATTACHMENT, hash = HASH) => listHistoricalWordExplanations(ownedStore, attachment, hash),
      next: (attachment = ATTACHMENT, hash = HASH) => service.run({packageKey: selected.packageKey, capability: profile.capability,
        operation: profile.operation, payload: {attachmentId: attachment, contentSha256: hash}, valueFormat: 'exact-json'}),
    };
  } catch (cause) {
    const failures: unknown[] = [cause];
    try {await service.shutdown(); if (store) await store.sharedAgentConnection().close();} catch (cleanup) {failures.push(cleanup);}
    try {await catalog[Symbol.asyncDispose](); projection.close();} catch (cleanup) {failures.push(cleanup);}
    throw failures.length === 1 ? cause : new AggregateError(failures, 'word list startup cleanup failed', {cause});
  }
}
export type WordRuntime = Awaited<ReturnType<typeof openWordRuntime>>;

export async function seedWordSource(profile: WordProfile, runtime: WordRuntime): Promise<void> {
  await mkdir(path.join(profile.paths.dataDirectory, 'objects'), {recursive: true});
  await writeFile(path.join(profile.paths.dataDirectory, 'objects', HASH), content);
  await database(runtime.store, async db => {
    await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/octet-stream',?3,?4)",
      [HASH, HASH, content.length, at]);
    await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Synthetic word-list source',?2,?2)", [ITEM, at]);
    await db.run("insert into attachments(id,item_id,content_sha256,display_name,attachment_kind,created_at) values(?1,?2,?3,'fixture.bin','other',?4)", [ATTACHMENT, ITEM, HASH, at]);
  });
}

/** Remove only this fixture's allocated profile after its real owners close. */
export async function removeWordProfile(profile: WordProfile): Promise<void> {await rm(profile.root, {recursive: true, force: true});}
