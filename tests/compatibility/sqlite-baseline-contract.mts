import assert from 'node:assert/strict';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {createNoteTextProjection} from '@research-assistant/note-query';
import {applyOriginalMigrations} from './sqlite-baseline-runner.mts';
import {journalOperationId, registerBaselineFunctions, utcMillis} from './sqlite-baseline-functions.mts';

const directory = fileURLToPath(new URL('../../.tmp/stages-1-2/sqlite-baseline/', import.meta.url));
await rm(directory, {recursive: true, force: true});
await mkdir(directory, {recursive: true});
const adapters = {text: createNoteTextProjection()};
const passed: string[] = [];
const pending = ['Canonical note block-document SQL projection port',
  'New TypeScript query-key engine and derived-key rebuild',
  'Production paired Raft-to-WAL physical format conversion and interrupted upgrade'];
const filename = path.join(directory, 'full-chain.sqlite');
let database = await sqlite3.open(filename);
const original = await applyOriginalMigrations(database, {adapters});
assert.equal(original.applied.length, 231);
assert.equal(original.applied.at(-1), 232);
assert.equal(original.applied.includes(214), false);
assert.deepEqual(original.functions.calls, {});
assert.equal((await database.get('select count(*) as count from migration_checksums'))?.count, 231);
assert.equal((await database.get('pragma integrity_check'))?.integrity_check, 'ok');
assert.deepEqual(await database.all('pragma foreign_key_check'), []);
passed.push('231 immutable SQL definitions through version 232 on native SQLite');
await database.close();
database = await sqlite3.open(filename);
const reopened = await applyOriginalMigrations(database, {adapters});
assert.equal(reopened.applied.length, 0);
assert.equal(reopened.verified.length, 231);
passed.push('full chain reopen and all deployed checksums');

// Preserve every approved historical checksum rather than overwriting receipts.
const historical = [
  [63, '279d69137ddccd449e801429f99462cbff2da17c812c44b972016564d0219d05'],
  [110, '23ab9589f76abe3f71a633c498a24f045dc1ffd6ebb687ffd5111af12d49790e'],
  [114, '42f00e2d7ebec85129f493ad665cff5e13a6b22cdb4fcfff10fcc97bf9e985f5'],
  [118, 'e9b9421430411680fdc518034a3cf00c63246bcd7621ec9716cf93520a1932b7'],
  [136, 'f720122dafd68e14302352941e8987bea4922bf0c4798fbf99a913e12b7be463'],
  [143, '4c772a1ce2bccc8ac95feebf4e0437b4518cedf4dc4f53cec03c5738ec8d7482'],
  [147, 'a0b376c0cd3b74b92b35e20563515b151e1376b909fb66f16859c066881ccd0d'],
  [184, '7248840b62df4b0e4d6e4ace7eb96f7278f32289d2a4ef0a478548d5ad85fc54'],
] as const;
for (const [version, hash] of historical) await database.run('update migration_checksums set sha256=? where version=?', hash, version);
await applyOriginalMigrations(database, {adapters});
for (const [version, hash] of historical) assert.equal((await database.get('select sha256 from migration_checksums where version=?', version))?.sha256, hash);
passed.push('eight exact historical checksum exceptions remain immutable');
await database.run('update migration_checksums set sha256=? where version=232', '0'.repeat(64));
await assert.rejects(applyOriginalMigrations(database, {adapters}), /MIGRATION_CHECKSUM_MISMATCH 232/);
passed.push('unexpected deployed checksum rejects reopen');
await database.close();

for (const through of [2, 62, 120, 197, 211, 231]) {
  const file = path.join(directory, `seeded-v${through}.sqlite`);
  let seeded = await sqlite3.open(file);
  await applyOriginalMigrations(seeded, {through, adapters});
  const title = '合成🙂\u0000bibliography';
  const identity = `seed-${through}`;
  await seeded.run(`insert into bibliographic_items(id,item_type,title,abstract_text,created_at,updated_at)
    values (?,'journalArticle',?,'synthetic preserved abstract','2026-11-17T00:00:00Z','2026-11-17T00:00:00Z')`, identity, title);
  await seeded.close();
  seeded = await sqlite3.open(file);
  const upgrade = await applyOriginalMigrations(seeded, {adapters});
  assert.equal(upgrade.applied.at(-1), 232);
  assert.equal((await seeded.get('select title from bibliographic_items where id=?', identity))?.title, title);
  assert.deepEqual(await seeded.all('pragma foreign_key_check'), []);
  assert.equal((await seeded.get('pragma integrity_check'))?.integrity_check, 'ok');
  await seeded.close();
  passed.push(`seeded bibliography upgrade from v${through} preserves Unicode and NUL`);
}

database = await sqlite3.open(path.join(directory, 'interrupt.sqlite'));
await applyOriginalMigrations(database, {through: 231, adapters});
await assert.rejects(applyOriginalMigrations(database, {adapters, afterStatements: async version => {
  if (version === 232) throw new Error('SYNTHETIC_MIGRATION_COMMIT_STOP');
}}), /MIGRATION_APPLY_FAILED 232/);
assert.equal((await database.get('select max(version) as version from schema_migrations'))?.version, 231);
assert.equal((await database.get('pragma foreign_keys'))?.foreign_keys, 1);
assert.equal((await database.get('select count(*) as count from migration_checksums where version=232'))?.count, 0);
await database.close();
database = await sqlite3.open(path.join(directory, 'interrupt.sqlite'));
assert.deepEqual((await applyOriginalMigrations(database, {adapters})).applied, [232]);
await database.close();
passed.push('migration 232 rollback restores FK mode and retries after reopen');

database = await sqlite3.open(path.join(directory, 'future.sqlite'));
await applyOriginalMigrations(database, {through: 2, adapters});
await database.run("insert into schema_migrations values(999,'synthetic future')");
await assert.rejects(applyOriginalMigrations(database, {adapters}), /MIGRATION_FUTURE_SCHEMA/);
await database.close();
passed.push('future schema rejects startup');

database = await sqlite3.open(path.join(directory, 'unknown-retired.sqlite'));
await applyOriginalMigrations(database, {through: 2, adapters});
await database.run("insert into schema_migrations values(214,'synthetic unknown retired version')");
await assert.rejects(applyOriginalMigrations(database, {adapters}), /MIGRATION_UNKNOWN_SCHEMA 214/);
await database.close();
passed.push('unknown retired version 214 rejects startup even below current maximum');

database = await sqlite3.open(path.join(directory, 'note-key-unavailable.sqlite'));
await applyOriginalMigrations(database, {through: 197, adapters});
await database.run(`insert into note_pages(id,title,created_at,updated_at)
  values ('synthetic-note','笔记2','2026-11-17T00:00:00Z','2026-11-17T00:00:00Z')`);
await assert.rejects(applyOriginalMigrations(database, {adapters}), /MIGRATION_APPLY_FAILED 198/);
assert.equal((await database.get('select max(version) as version from schema_migrations'))?.version, 197);
assert.equal((await database.get("select count(*) as count from sqlite_master where name='note_catalog_order_state'"))?.count, 0);
assert.equal((await database.get('select title from note_pages'))?.title, '笔记2');
await database.close();
passed.push('missing persistent ICU key blocks seeded notes and rolls back original migration 198');

database = await sqlite3.open(':memory:');
const functions = registerBaselineFunctions(database, adapters);
assert.equal((await database.get('select data_text_trim_v1(?) as value', '\u0085\ufeffx\u0085'))?.value, '\ufeffx');
assert.equal((await database.get('select data_text_collapse_whitespace_v1(?) as value', 'a\u0085\u2003b'))?.value, 'a b');
assert.equal((await database.get('select data_text_char_count_v1(?) as value', 'a🙂\u0000b'))?.value, 4);
assert.equal((await database.get('select data_text_prefix_v1(?,?) as value', 'a🙂\u0000b', 3))?.value, 'a🙂\u0000');
assert.equal((await database.get('select data_text_lowercase_v1(?) as value', 'İ ΟΣ'))?.value, 'i\u0307 ος');
assert.equal((await database.get('select ra_writing_note_title_v1(?) as value', '文献/研究🙂.rAnOtE'))?.value, '研究🙂');
const conversation = 'a5eea9f4-f6af-4b9d-a876-d95312a3eb7e';
const batch = 'cff8b4a8-25c2-4cea-9984-a322738aee0f';
assert.equal((await database.get('select data_journal_operation_id(?,?) as value', conversation, batch))?.value, journalOperationId(conversation, batch));
await assert.rejects(database.get('select data_journal_operation_id(?,?)', '00000000-0000-0000-0000-000000000000', batch));
for (const [value, expected] of [
  ['1970-01-01T00:00:00Z', 0], ['1969-12-31T23:59:59.999999999Z', -1],
  ['2024-02-29T00:00:00+08:00', 1709136000000], ['2023-02-29T00:00:00Z', null],
  ['2024-02-30T00:00:00Z', null], ['2024-01-01T24:00:00Z', null], ['2016-12-31T23:59:60Z', null],
] as const) assert.equal(utcMillis(value), expected, value);
const flags = await database.all("select flags,narg,name from pragma_function_list where name glob 'ra_*_v1' or name glob 'data_*_v1' or name='data_journal_operation_id'");
for (const flag of flags) assert.equal(Number(flag.flags) & 0x200800, 0x200800, String(flag.name));
assert.ok(flags.every(flag => Number(flag.narg) >= 1));
await database.close();
passed.push('deployed value function arities, innocuous flags, UUID identities, Unicode and strict RFC3339 edge cases');

const result = {node: process.version, driver: '@appthreat/sqlite3@9.1.0', sourceRevision: original.revision,
  definitions: original.applied.length, maxVersion: original.applied.at(-1), passed, pending,
  emptyChainFunctionCalls: original.functions.calls, functionChecks: functions.calls,
  classification: 'Exact SQL schema and bibliography upgrades; populated historical note/rollback coverage has its own probe'};
await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({count: passed.length, passed, pending}));
