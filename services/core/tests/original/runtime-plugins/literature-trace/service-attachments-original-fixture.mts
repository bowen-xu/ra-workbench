import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Complete original service/attachments/tests.rs Fixture::new and read. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AttachmentResources, execute, type AttachmentRequest} from '../../../../src/runtime-plugins/literature-attachments/index.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {literatureFixture, TempDir, readManifest, array} from '../native/package-original-fixture.mts';
import {SQL, PDF} from './service-lifecycle-original-resources.mts';
export {PDF};
export async function fixture(t: TestContext) {
  const {root: package_, catalog} = await literatureFixture(t, Buffer.from('synthetic, never executed')), directory = path.join(package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file);
  array(manifest.provides).push({id: 'literature.attachments', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
  const source = joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');
  for (const name of await fs.readdir(source)) if (name.startsWith('attachment-') || name === 'catalog-save-duplicate-insert.v1.sql') await fs.copyFile(path.join(source, name), path.join(directory, 'data', name));
  const selected = (await catalog.discover()).packages[0], resources = await AttachmentResources.load(catalog, requireFixtureValue(selected)), data = await TempDir.create();
  let store:AppStore|undefined,service:LiteratureTraceService|undefined;
  t.after(async()=>{await service?.shutdown();await store?.sharedAgentConnection().close();await data[Symbol.asyncDispose]();});
  const db = await openFixtureConnection(':memory:',async connection=>{if(store)await store.sharedAgentConnection().close();else await connection.close();});await migrate(db); await db.exec(SQL.attachments[0]);
  const objects = path.join(data.path, 'objects'); await fs.mkdir(objects); store = await AppStore.forTest(db, objects);const sourcePdf = path.join(data.path, 'source.pdf'); await fs.writeFile(sourcePdf, PDF);
  const result = await execute(store, resources, {kind: 'attach', itemId: 'paper', path: sourcePdf}, null); assert.equal(result.kind, 'attachment'); if (result.kind !== 'attachment') assert.fail('attachment');
  service=new LiteratureTraceService(catalog);
  return {package_, data, service, store, key: requireFixtureValue(selected).packageKey, attachmentId: result.value.id, read: (): AttachmentRequest => ({kind: 'read', attachmentId: result.value.id})};
}
