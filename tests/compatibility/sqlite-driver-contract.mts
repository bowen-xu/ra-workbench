import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdir, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = path.join(root, '.tmp/stages-1-2/sqlite-driver');
await mkdir(directory, {recursive: true});
const filename = path.join(directory, 'synthetic.sqlite');
for (const suffix of ['', '-wal', '-shm']) await rm(filename + suffix, {force: true});

const builtin = new DatabaseSync(':memory:');
builtin.function('baseline_identity', {deterministic: true}, value => value);
const builtinFlags = builtin.prepare("select flags from pragma_function_list where name='baseline_identity'").get();
assert.ok(builtinFlags);
assert.equal(Number(builtinFlags.flags) & 0x200000, 0);
builtin.exec('pragma trusted_schema=off; create table input(value text); create view output as select baseline_identity(value) as value from input;');
assert.throws(() => builtin.prepare('select * from output').all(), /unsafe use/);
builtin.close();

const database = await sqlite3.open(filename);
database.configure('integerMode', 'mixed');
database.function('baseline_identity', {deterministic: true, innocuous: true, directOnly: false}, value => value);
const flags = await database.get("select flags from pragma_function_list where name='baseline_identity'");
assert.ok(flags);
assert.equal(Number(flags.flags) & (0x200000 | 0x800), 0x200000 | 0x800);
await database.exec(`
  pragma journal_mode=wal;
  pragma foreign_keys=on;
  pragma trusted_schema=off;
  create table input(id integer primary key, value text not null);
  create view output as select id, baseline_identity(value) as value from input;
  create virtual table search using fts5(body);
`);
const identity = 9007199254740993n;
await database.run('insert into input values (?, ?)', identity, '合成🙂\u0000文献');
const row = await database.get('select * from output where id=?', identity);
assert.equal(row?.id, identity);
assert.equal(row?.value, '合成🙂\u0000文献');
await database.run('insert into search(body) values (?)', 'synthetic evidence');
assert.equal((await database.get("select count(*) as count from search where search match 'evidence'"))?.count, 1);
await assert.rejects(database.transaction(async transaction => {
  await transaction.run('insert into input values (?, ?)', 2, 'rolled back');
  throw new Error('synthetic rollback');
}), /synthetic rollback/);
assert.equal((await database.get('select count(*) as count from input'))?.count, 1);
database.authorizer({default: 'allow', deny: [{action: sqlite3.DROP_TABLE}]});
await assert.rejects(database.exec('drop table input'), /authorized|authorization/i);
database.authorizer(null);
const version = await database.get('select sqlite_version() as version');
await database.close();

const reopened = await sqlite3.open(filename);
reopened.configure('integerMode', 'mixed');
assert.equal((await reopened.get('select id from input'))?.id, identity);
assert.equal((await reopened.get('pragma integrity_check'))?.integrity_check, 'ok');
await reopened.close();

const result = {node: process.version, platform: process.platform, arch: process.arch,
  builtin: {innocuous: false, flags: builtinFlags.flags},
  candidate: {package: '@appthreat/sqlite3', version: '9.1.0', sqlite: version?.version,
    flags: flags.flags, precompiled: true},
  passed: ['innocuous function with trusted_schema=off', 'FTS5', 'Int64 BigInt',
    'Unicode and embedded NUL', 'transaction rollback', 'authorizer deny', 'WAL reopen', 'integrity check']};
await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
