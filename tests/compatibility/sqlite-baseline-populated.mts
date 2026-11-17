import assert from 'node:assert/strict';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {applyOriginalMigrations} from './sqlite-baseline-runner.mts';
import {loadLegacyAgentReference, loadLegacyNoteQuery} from './sqlite-baseline-reference.mts';

const directory = fileURLToPath(new URL('../../.tmp/stages-1-2/sqlite-populated/', import.meta.url));
await rm(directory, {recursive: true, force: true});
await mkdir(directory, {recursive: true});
const query = await loadLegacyNoteQuery();
const legacy = await loadLegacyAgentReference();
const options = {adapters: query, rollbackProjection: legacy.agent};
const passed: string[] = [];
const noteFile = path.join(directory, 'notes-v197.sqlite');
let database = await sqlite3.open(noteFile);
await applyOriginalMigrations(database, {...options, through: 197});
const titles = ['笔记10', '笔记2', '阿尔法', '研究🙂\u0000资料', 'École', 'e\u0301cole'];
for (const [index, title] of titles.entries()) {
  await database.run(`insert into note_pages(id,title,created_at,updated_at) values (?,?,'2026-11-17T00:00:00Z','2026-11-17T00:00:00Z')`,
    String(index), title);
}
await assert.rejects(applyOriginalMigrations(database, {...options, afterStatements: async version => {
  if (version === 198) throw new Error('SYNTHETIC_198_AFTER_KEY_BACKFILL');
}}), /MIGRATION_APPLY_FAILED 198/);
assert.equal((await database.get('select max(version) as version from schema_migrations'))?.version, 197);
assert.equal((await database.get("select count(*) as count from sqlite_master where name='note_catalog_order_state'"))?.count, 0);
assert.deepEqual((await database.all('select title from note_pages order by id')).map(row => row.title), titles);
await database.close();
database = await sqlite3.open(noteFile);
const notes = await applyOriginalMigrations(database, options);
assert.equal(notes.applied.at(-1), 232);
for (const [index, title] of titles.entries()) {
  const row = await database.get('select title,catalog_title_key from note_page_catalog where id=?', String(index));
  assert.equal(row?.title, title);
  assert.deepEqual(row?.catalog_title_key, Buffer.from(query.sortKey(title)));
}
assert.equal((await database.get('select collation_version from note_catalog_order_state'))?.collation_version,
  'icu4x-2.3.1/zh-CN/kn-primary/v1');
const ordered = await database.all('select id from note_page_catalog order by catalog_title_key,id');
const expectedOrder = titles.map((title, index) => ({id: String(index), key: Buffer.from(query.sortKey(title))}))
  .toSorted((left, right) => Buffer.compare(left.key, right.key) || left.id.localeCompare(right.id)).map(row => row.id);
assert.deepEqual(ordered.map(row => row.id), expectedOrder);
const keys = await database.all('select id,hex(catalog_title_key) as key from note_page_catalog order by id');
await database.close();
database = await sqlite3.open(noteFile);
await applyOriginalMigrations(database, options);
assert.deepEqual(await database.all('select id,hex(catalog_title_key) as key from note_page_catalog order by id'), keys);
assert.equal((await database.get('pragma integrity_check'))?.integrity_check, 'ok');
await database.close();
passed.push('v198 original ICU4X bytes with seeded Chinese/numeric/accent/Unicode/NUL notes');
passed.push('v198 populated backfill interruption rolls back DDL, rows and version, then reopens');
passed.push('v232 cold reopen preserves historical collation identity and exact keys');

const conversationId = '00000000-0000-0000-0000-000000000001';
async function seedRollback(filename: string, corrupt = false): Promise<void> {
  const database = await sqlite3.open(filename);
  try {
    await applyOriginalMigrations(database, {...options, through: 211});
    await database.run('insert into agent_conversations(id,title) values (?,?)', conversationId, 'synthetic rollback ledger');
    await database.transaction(async transaction => {
      for (const [index, event] of legacy.events.entries()) {
        assert.ok(typeof event === 'object' && event !== null);
        const stored = corrupt && index === 0 ? {...event, seq: 7} : event;
        await transaction.run('insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values (?,?,1,?)',
          conversationId, index, JSON.stringify(stored));
      }
      await transaction.run('update agent_conversations set durable_count=? where id=?', legacy.events.length, conversationId);
      await transaction.run(`insert into data_sql_operation_receipts values ('00000000-0000-4000-8000-000000000004',
        '00000000-0000-4000-8000-000000000005','agent.rollback_authority',1,?,0,'null')`, Buffer.alloc(32, 7));
    });
  } finally {await database.close();}
}

const rollbackFile = path.join(directory, 'rollback-v211.sqlite');
await seedRollback(rollbackFile);
database = await sqlite3.open(rollbackFile);
const before = await database.all('select * from agent_journal_records order by conversation_id,ordinal');
const receipt = await database.all('select * from data_sql_operation_receipts');
const messages = await database.all('select * from agent_messages order by conversation_id,start_ordinal');
await assert.rejects(applyOriginalMigrations(database, {...options, afterStatements: async version => {
  if (version === 212) throw new Error('SYNTHETIC_212_AFTER_BACKFILL');
}}), /MIGRATION_APPLY_FAILED 212/);
assert.equal((await database.get('select max(version) as version from schema_migrations'))?.version, 211);
assert.equal((await database.get("select count(*) as count from sqlite_master where name='agent_rolled_back_turns'"))?.count, 0);
assert.deepEqual(await database.all('select * from agent_journal_records order by conversation_id,ordinal'), before);
await database.close();
database = await sqlite3.open(rollbackFile);
await applyOriginalMigrations(database, options);
const removed = await database.all('select turn_id,rollback_ordinal from agent_rolled_back_turns order by turn_id');
assert.deepEqual(removed.map(row => row.turn_id), [10, 20, 30, 40].map(value => '00000000-0000-0000-0000-' + value.toString(16).padStart(12, '0')));
assert.deepEqual(removed.map(row => row.rollback_ordinal), [18, 18, 17, 17]);
assert.deepEqual(await database.all('select * from agent_journal_records order by conversation_id,ordinal'), before);
assert.deepEqual(await database.all('select * from data_sql_operation_receipts'), receipt);
assert.deepEqual(await database.all('select * from agent_messages order by conversation_id,start_ordinal'), messages);
const visible = await database.all(`select m.turn_id,m.body from agent_messages m where not exists(
  select 1 from agent_rolled_back_turns r where r.conversation_id=m.conversation_id and r.turn_id=m.turn_id)`);
assert.deepEqual(visible.map(row => row.turn_id), ['00000000-0000-0000-0000-000000000032']);
assert.equal(visible[0]?.body, 'User input 50/1');
assert.equal((await database.get('pragma integrity_check'))?.integrity_check, 'ok');
assert.deepEqual(await database.all('pragma foreign_key_check'), []);
await database.close();
database = await sqlite3.open(rollbackFile);
assert.equal((await applyOriginalMigrations(database, options)).applied.length, 0);
assert.deepEqual(await database.all('select turn_id,rollback_ordinal from agent_rolled_back_turns order by turn_id'), removed);
await database.close();
passed.push('v212 replays original Rust-exported rollback fixture through archived public TS decoder/projection');
passed.push('v212 preserves immutable physical journal, completed message rows and existing v211 SQL receipt bytes');
passed.push('v212 interruption rolls back derived tombstones and version, then cold reopen succeeds');

const corruptFile = path.join(directory, 'rollback-corrupt.sqlite');
await seedRollback(corruptFile, true);
database = await sqlite3.open(corruptFile);
await assert.rejects(applyOriginalMigrations(database, options), /MIGRATION_APPLY_FAILED 212/);
assert.equal((await database.get('select max(version) as version from schema_migrations'))?.version, 211);
assert.equal((await database.get("select count(*) as count from sqlite_master where name='agent_rolled_back_turns'"))?.count, 0);
await database.close();
passed.push('v212 invalid historical event sequence stops upgrade atomically');

const result = {node: process.version, driver: '@appthreat/sqlite3@9.1.0', passed,
  historicalReferences: {noteQuery: query.receipt, agent: {revision: '864a8e559bad8324e60bd030f61c1c7e3c06fc43',
    sources: legacy.hashes, eventCount: legacy.events.length}},
  pending: ['Canonical note block-document SQL projection port',
    'New TypeScript query-key engine selection and versioned derived-key rebuild',
    'Physical paired Raft-to-WAL conversion and full old-schema pending-tail startup']};
await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({count: passed.length, passed, pending: result.pending}));
