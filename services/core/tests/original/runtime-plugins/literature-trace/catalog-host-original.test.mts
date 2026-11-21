import {NativeHostErrorSerde} from '../../../../src/runtime-plugins/native/diagnostics.mts';
import {must} from '../../agent/model-contracts-original/fixture.mts';
/** Real reply payload identity mismatch retires the actual service child; no planner substitute. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {CatalogOutputSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {literatureFixture, readManifest, array, TempDir, failure, exists} from '../native/package-original-fixture.mts';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {timeout} from './service-original-fixture.mts';
import {success} from './catalog-original-fixture.mts';
import {resourceDirectory, onConnection, integer} from './data-original-fixture.mts';
import {catalogHostSql as SQL, catalogHost_WRONG_DTO_HOST} from './foundations-original-resources.mts';

test('wrong_projection_id_in_a_valid_real_reply_retires_and_reaps_the_service_host', {skip: process.platform === 'win32'}, async t => {
  const output = Buffer.from(CatalogOutputSerde.encode({kind: 'projection', outcome: success(['wrong-result-only-id'])})).toString(); assert.equal(output.includes("'"), false, 'fixture uses one shell literal');
  const script = catalogHost_WRONG_DTO_HOST.replace('__OUTPUT__', output), {root: packageRoot, catalog} = await literatureFixture(t, Buffer.from(script)), packageDirectory = path.join(packageRoot.path, 'writing'), manifestPath = path.join(packageDirectory, 'manifest.json'), manifest = await readManifest(manifestPath);
  array(manifest.provides).push({id: 'literature.catalog-read', version: 1n}); await fs.writeFile(manifestPath, encodeJsonValue(manifest));
  for (const name of ['list-active-ids', 'search-fts-ids', 'search-year-ids', 'item-main', 'item-creators', 'item-tags', 'item-attachments', 'item-project-ids', 'item-metadata-sources']) {const filename = `catalog-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), filename), path.join(packageDirectory, 'data', filename));}
  const key = must((await catalog.discover()).packages[0]).packageKey;
  await using dataRoot = await TempDir.create();
  let database: Database | undefined;
  const sql = await openFixtureConnection(path.join(dataRoot.path, 'catalog.sqlite3'), async connection => {await database?.close(); if (connection.open) await connection.close();}); await migrate(sql);
  await using ownedDatabase = await Database.open(sql, path.join(dataRoot.path, 'data-log'));
  database = ownedDatabase;
  await onConnection(database, db => db.run(SQL[0], []));
  const staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory); const directory = staged.inputDirectory.path(), executable = staged.directory.path(), host = NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision); await timeout(host.initialize());
  const service = new LiteratureTraceService(catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();}
  const error = await failure(() => timeout(service.readCatalog(database, key, {kind: 'get', id: 'requested-source-only-id'})));
  assert.equal(error.code, 'plugin_host_response_mismatch'); assert.equal(error.pluginId, 'literature_library'); assert.equal(error.packageKey, key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.ok(error.exitCode !== null || error.signal !== null); assert.equal(error.cleanupError, null, `safe native cleanup diagnostic: ${error}`);
  assert.equal(service.host, null); assert.equal(service.cleanupFailed.value, false); assert.equal(await exists(directory) || await exists(executable), false);
  const diagnostic = Buffer.from(NativeHostErrorSerde.encode(error)).toString(); for (const privateValue of ['wrong-result-only-id', 'requested-source-only-id', dataRoot.path]) assert.equal(diagnostic.includes(privateValue), false);
  assert.equal(await onConnection(database, db => integer(db, SQL[1])), 1n); await timeout(service.shutdown());
});
