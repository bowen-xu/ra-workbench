import assert from 'node:assert/strict';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {test} from 'node:test';
import {sources} from '../../src/app/core-sources.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts, type AppStoreSources} from '../../src/storage/ports.mts';
import {PRODUCTION_IDENTIFIER} from '../../src/storage/environment.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {projectionRuntimeFor} from '../../src/notes/catalog/text-projection.mts';
import {checkReady} from '../../src/notes/catalog/order-keys.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {JournalCommand} from '../../src/data-interface/journal/command.mts';

async function closeStore(store: AppStore): Promise<void> {
  await store.sharedAgentConnection().close();
}

test('AppStore open and paired reopen borrow the App-selected real projection runtime', async () => {
  const directory = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/app-store-query-', import.meta.url)));
  using runtime = await openNoteProjectionRuntime();
  const events: {name: string; payload: JsonValue}[] = [];
  const app = {
    identifier: PRODUCTION_IDENTIFIER, isDebugBuild: false, usesDevelopmentData: false,
    appDataDirectory: () => path.join(directory, 'data'),
    appConfigurationDirectory: () => path.join(directory, 'configuration'),
    runtimeEvents: new RuntimeEvents((name, payload) => {events.push({name, payload});}),
  };
  const selected: AppStoreSources = {...sources(), noteProjectionRuntime: runtime};
  let store: AppStore | undefined;
  try {
    store = await AppStore.open(app, selected);
    assert.equal(store.textEditors().events, app.runtimeEvents);
    await store.textEditors().publishReviewReceipt([], new Map());
    assert.deepEqual(events, [{name: 'research-note-text-receipt', payload: {pages: []}}]);
    await store.query(async sql => {
      assert.equal(projectionRuntimeFor(sql), runtime);
      await sql.exec("create table reopen_fixture(id integer primary key, value text not null); insert into reopen_fixture values(1,'原始资料');");
      assert.equal((await sql.get("select hex(ra_note_sort_key_v1('笔记2')) as key"))?.key, '532369C20F04');
    });
    const state = await store.query(sql => sql.get('select epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1'));
    assert.equal(state?.bootstrap_state, 'ready');
    assert.equal(typeof state?.epoch, 'string');
    await closeStore(store); store = undefined;
    assert.equal(runtime.text.fold('A'), 'a', 'closing SQL must not close the borrowed App owner');
    store = await AppStore.open(app, selected);
    await store.clone().query(async sql => {
      assert.equal(projectionRuntimeFor(sql), runtime);
      assert.equal((await sql.get('select value from reopen_fixture where id=1'))?.value, '原始资料');
      assert.deepEqual(await sql.get('select epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1'), state);
      assert.equal((await sql.get("select hex(ra_note_sort_key_v1('笔记10')) as key"))?.key, '532369C20F0C');
      await checkReady(sql, {category: 'all', view: 'all', limit: null, cursor: null, search: null, sort: null}, false, runtime.collation.collationVersion);
      assert.equal((await sql.get('select collation_version from note_catalog_order_state where id=1'))?.collation_version, runtime.collation.collationVersion);
    });
  } finally {
    try {if (store !== undefined) await closeStore(store);}
    finally {await rm(directory, {recursive: true, force: true});}
  }
});

test('AppStore rejects an absent runtime before creating a database or directories', async () => {
  const directory = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/app-store-query-missing-', import.meta.url)));
  try {
    const paths = {dataDirectory: path.join(directory, 'data'), agentConfigurationDirectory: path.join(directory, 'configuration')};
    const ports = AppStorePorts.withEvents(new RuntimeEvents(() => {}), sources());
    await assert.rejects(AppStore.openWithPaths(paths, ports), /note_catalog_projection_runtime_missing/u);
    assert.deepEqual(await readdir(directory), []);
  } finally {await rm(directory, {recursive: true, force: true});}
});

test('final AppStore close materializes an accepted Agent command before physical reopen', async () => {
  const directory = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/app-store-close-pending-', import.meta.url)));
  using runtime = await openNoteProjectionRuntime();
  const dataDirectory = path.join(directory, 'data');
  const paths = {dataDirectory, agentConfigurationDirectory: path.join(directory, 'configuration')};
  const ports = AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime});
  let store: AppStore | undefined;
  try {
    store = await AppStore.openWithPaths(paths, ports);
    const database = store.sharedAgentConnection();
    const conversation = randomUUID();
    const command = JournalCommand.new(conversation, randomUUID(), 0n, [], '待物化的会话', 0n);
    const receipt = await database.write(command, {mode: 'automatic', durability: 'device'});
    assert.equal(receipt.materialized, false);
    // Direct physical observation avoids making the read barrier materialize first.
    await database.raw.run(async sql => {
      assert.equal(await sql.get('select title from agent_conversations where id=?1', conversation), undefined);
      assert.equal(BigInt(String((await sql.get('select materialized_position from data_runtime_state'))?.materialized_position)), 0n);
    });
    await database.close(); store = undefined;
    // Inspect before opening a coordinator, so replay cannot conceal a missed final drain.
    const sql = await sqlite3.open(path.join(dataDirectory, 'research-assistant.sqlite3'));
    try {
      assert.deepEqual(await sql.get('select title,durable_count from agent_conversations where id=?1', conversation), {title: '待物化的会话', durable_count: 0});
      const state = await sql.get('select epoch,materialized_position from data_runtime_state');
      assert.equal(state?.epoch, receipt.epoch);
      assert.equal(BigInt(String(state?.materialized_position)), receipt.position);
      const saved = await sql.get('select epoch,position from data_operation_receipts where operation_id=?1', receipt.operationId);
      assert.equal(saved?.epoch, receipt.epoch);
      assert.equal(BigInt(String(saved?.position)), receipt.position);
    } finally {await sql.close();}
    store = await AppStore.openWithPaths(paths, ports);
    const replayed = await store.sharedAgentConnection().write(command, {mode: 'immediate', durability: 'device'});
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.position, receipt.position);
    assert.equal(replayed.epoch, receipt.epoch);
  } finally {
    try {if (store !== undefined) await closeStore(store);}
    finally {await rm(directory, {recursive: true, force: true});}
  }
});
