import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {MIGRATIONS} from '../../src/storage/migrations.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {commitKnowledgeMaps, loadKnowledgeMaps} from '../../src/knowledge-map/store.mts';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

/** A deployed v234 pair: the same physical database and log without the new migration. */
test('a deployed v234 database upgrades in place, keeps its data and reopens', async t => {
  const parent = resolve('.tmp/knowledge-map-upgrade'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'db-')); t.after(() => rm(root, {recursive: true, force: true}));
  using runtime = await openNoteProjectionRuntime();
  const paths = {dataDirectory: join(root, 'data'), agentConfigurationDirectory: join(root, 'configuration')};
  const open = () => AppStore.openWithPaths(paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime}));
  const created = await open();
  await created.query(sql => sql.exec("create table upgrade_sentinel(value text not null); insert into upgrade_sentinel values('原始资料');"));
  await created.sharedAgentConnection().close();
  const database = await sqlite3.open(join(paths.dataDirectory, 'research-assistant.sqlite3'));
  const deployed = MIGRATIONS.find(value => value.version === 235); assert.ok(deployed);
  try {
    for (const table of ['knowledge_map_commit_receipts', 'knowledge_map_themes', 'knowledge_map_references', 'knowledge_map_associations', 'knowledge_map_nodes', 'knowledge_maps', 'knowledge_map_state'])
      await database.exec(`drop table ${table}`);
    await database.exec('drop table plugin_operation_receipts; drop table plugin_data_migrations;');
    await database.exec('delete from schema_migrations where version >= 235; delete from migration_checksums where version >= 235;');
  } finally {await database.close();}
  for (let generation = 0; generation < 2; generation++) {
    const store = await open();
    try {
      await store.query(async sql => {
        assert.equal((await sql.get('select value from upgrade_sentinel'))?.value, '原始资料');
        assert.equal((await sql.get('select sha256 from migration_checksums where version = 235'))?.sha256, deployed.sha256);
        assert.deepEqual(await sql.all('pragma foreign_key_check'), []);
      });
      if (generation === 0) await commitKnowledgeMaps(store, decodeJsonValue(Buffer.from(JSON.stringify({requestId: 'upgrade', changes: [], themes: {themes: [{id: 't', name: '主题', style: {}}], expectedRevision: 0}}))));
      else assert.match(Buffer.from(encodeJsonValue(await loadKnowledgeMaps(store))).toString(), /"revision":1/u);
    } finally {await store.sharedAgentConnection().close();}
  }
});
