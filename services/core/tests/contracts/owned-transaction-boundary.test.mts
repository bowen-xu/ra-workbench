import {observeSql} from '../../src/storage/sql-authorizer.mts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {NativeSqliteError} from '../../src/storage/native-sqlite/types.mts';
import {OwnedTransaction, BoundaryError, settleWith, confirmWith} from '../../src/hbs-storage/boundary.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {sources} from '../../src/app/core-sources.mts';
import {createTemplate, Error as ResourceError} from '../../src/structured-resources/index.mts';
import type {Connection} from '../../src/storage/connection.mts';

const sqlCode = (code: string) => (cause: unknown): boolean => code === 'SQLITE_CONSTRAINT_FOREIGNKEY'
  ? cause instanceof NativeSqliteError && cause.errno === 787
  : cause instanceof Error && 'code' in cause && cause.code === code;
const openConnection = (() => {
  const factory = sources().sqlConnectionFactory;
  if (factory === undefined) throw new Error('OWNED_TRANSACTION_SQL_FACTORY_MISSING');
  return factory;
})();
async function database(t: TestContext): Promise<Connection> {
  const db = await openConnection(':memory:');
  db.configure('integerMode', 'bigint');
  t.after(async () => {await observeSql(db, null); if (db.inTransaction) await db.exec('ROLLBACK'); await db.close();});
  await db.exec('create table fixture(value text)');
  return db;
}
async function deferredConstraint(db: Connection): Promise<void> {
  await db.exec('pragma foreign_keys=on; create table parent(id primary key); create table child(parent_id references parent(id) deferrable initially deferred)');
}
async function application(t: TestContext, run: (db: Connection) => Promise<void>): Promise<void> {
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url)); await mkdir(temporary, {recursive: true});
  const directory = await mkdtemp(join(temporary, 'owned-template-')), runtime = await openNoteProjectionRuntime();
  let store: AppStore | undefined;
  t.after(async () => {try {await store?.sharedAgentConnection().close();} finally {runtime.close(); await rm(directory, {recursive: true, force: true});}});
  store = await AppStore.openWithPaths({dataDirectory: join(directory, 'data'), agentConfigurationDirectory: join(directory, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime}));
  await store.query(run);
}

test('unchecked deferred transactions commit once and dispose without undoing committed data', async t => {
  const db = await database(t), tx = await OwnedTransaction.beginUnchecked(db);
  assert.equal(tx.connection, db); assert.equal(db.inTransaction, true);
  await db.run("insert into fixture values('committed')");
  await tx.commit(); await tx[Symbol.asyncDispose](); await tx[Symbol.asyncDispose]();
  assert.equal(db.inTransaction, false);
  assert.deepEqual(await db.all('select value from fixture'), [{value: 'committed'}]);
  await assert.rejects(tx.commit(), /transaction already consumed/u);
});

test('all begin entries refuse nesting without rolling back the existing owner', async t => {
  const db = await database(t), outer = await OwnedTransaction.begin(db);
  try {
    await db.run("insert into fixture values('outer')");
    for (const begin of [OwnedTransaction.begin, OwnedTransaction.beginUnchecked, OwnedTransaction.beginImmediate]) {
      await assert.rejects(begin(db), sqlCode('SQLITE_ERROR'));
      assert.equal(db.inTransaction, true);
    }
    await outer.commit();
  } finally {await outer[Symbol.asyncDispose]();}
  assert.deepEqual(await db.all('select value from fixture'), [{value: 'outer'}]);
});

test('immediate transactions reserve the writer before any write and release it after rollback', async t => {
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url)); await mkdir(temporary, {recursive: true});
  const directory = await mkdtemp(join(temporary, 'owned-transaction-'));
  const first = await openConnection(join(directory, 'data.sqlite')), second = await openConnection(join(directory, 'data.sqlite'));
  t.after(async () => {for (const db of [second, first]) {if (db.inTransaction) await db.exec('ROLLBACK'); await db.close();} await rm(directory, {recursive: true, force: true});});
  await first.exec('create table fixture(value text); pragma busy_timeout=0'); await second.exec('pragma busy_timeout=0');
  const writer = await OwnedTransaction.beginImmediate(first);
  assert.equal(first.inTransaction, true);
  await assert.rejects(OwnedTransaction.beginImmediate(second), sqlCode('SQLITE_BUSY'));
  assert.equal(second.inTransaction, false);
  const reader = await OwnedTransaction.beginUnchecked(second);
  try {await assert.rejects(second.run("insert into fixture values('blocked')"), sqlCode('SQLITE_BUSY'));}
  finally {await reader[Symbol.asyncDispose]();}
  await writer.rollback(); await writer[Symbol.asyncDispose]();
  const next = await OwnedTransaction.beginImmediate(second);
  try {await second.run("insert into fixture values('next')"); await next.commit();}
  finally {await next[Symbol.asyncDispose]();}
  assert.deepEqual(await first.all('select value from fixture'), [{value: 'next'}]);
});

test('default disposal and failed commit retain original best-effort rollback semantics', async t => {
  const db = await database(t);
  await assert.rejects(async () => {
    await using tx = await OwnedTransaction.beginImmediate(db);
    await tx.connection.run("insert into fixture values('discarded')"); throw new Error('synthetic operation failure');
  }, /synthetic operation failure/u);
  assert.equal(db.inTransaction, false); assert.deepEqual(await db.all('select value from fixture'), []);
  await deferredConstraint(db);
  const tx = await OwnedTransaction.beginUnchecked(db);
  await db.run('insert into child values(99)');
  await assert.rejects(tx.commit(), sqlCode('SQLITE_CONSTRAINT_FOREIGNKEY'));
  await tx[Symbol.asyncDispose](); assert.equal(db.inTransaction, false);
  assert.deepEqual(await db.all('select parent_id from child'), []);
});

test('explicit failed settlement remains unknown and keeps its transaction for recovery', async t => {
  const db = await database(t); await deferredConstraint(db);
  const tx = await OwnedTransaction.beginImmediate(db); await db.run('insert into child values(99)');
  const settled = await settleWith<never, string, string>(tx, {ok: true, value: 'not committed'}, 'write', true, true, String, String);
  assert.ok(settled.kind === 'failure'); assert.equal(settled.value.outcome, 'unknown'); assert.equal(settled.value.needsRecovery(), true);
  assert.throws(() => confirmWith(db, settled, true, String), cause => cause instanceof BoundaryError && cause.kind === 'failure' && cause.failure.phase === 'commit');
  await tx[Symbol.asyncDispose](); assert.equal(db.inTransaction, true);
  await db.exec('ROLLBACK'); assert.deepEqual(await db.all('select parent_id from child'), []);
});

test('a validation pause is exposed only after actual rollback and autocommit confirmation', async t => {
  const db = await database(t), tx = await OwnedTransaction.beginImmediate(db), need = {kind: 'synthetic-validation'};
  await db.run("insert into fixture values('not published')");
  const settled = await settleWith(tx, {ok: false, error: Flow.need<string, typeof need>(need)}, 'validation', true, true, String, String);
  assert.equal(db.inTransaction, false); assert.deepEqual(await db.all('select value from fixture'), []);
  assert.throws(() => confirmWith(db, settled, true, String), cause => cause instanceof BoundaryError && cause.kind === 'pause' && cause.pause.need() === need && cause.pause.outcome() === 'rolledBack');
  await tx[Symbol.asyncDispose]();
});

test('SQLite rollback denial cannot be reported as a confirmed validation pause', async t => {
  const db = await database(t), tx = await OwnedTransaction.beginImmediate(db);
  await db.run("insert into fixture values('unsettled')");
  await observeSql(db, [{action: sqlite3.TRANSACTION, argument1: 'ROLLBACK', decision: 'deny'}]);
  const settled = await settleWith(tx, {ok: false, error: Flow.need<string, string>('synthetic-validation')}, 'validation', true, true, String, String);
  assert.ok(settled.kind === 'failure'); assert.equal(settled.value.outcome, 'unknown');
  assert.equal(settled.value.rollbackError?.sqliteCode, 'AuthorizationForStatementDenied');
  assert.throws(() => confirmWith(db, settled, true, String), cause => cause instanceof BoundaryError && cause.kind === 'failure' && cause.failure.needsRecovery());
  await tx[Symbol.asyncDispose](); assert.equal(db.inTransaction, true);
  await observeSql(db, null); await db.exec('ROLLBACK'); assert.deepEqual(await db.all('select value from fixture'), []);
});

test('real template creation retains request ownership, atomic rollback and retry identity', async t => {
  await application(t, async db => {
    const first = await createTemplate(db, '  Synthetic template  ', 'create-fixture', null);
    assert.equal(first.title, 'Synthetic template'); assert.equal(first.revision, 0n);
    assert.equal(first.sourceUri, `source://agents/skills/edit-structured-resources/assets/reading/${first.id}.json`);
    const same = await createTemplate(db, 'Another title', 'create-fixture', null); assert.equal(same.id, first.id); assert.equal(same.title, first.title);
    await assert.rejects(createTemplate(db, 'Another title', 'create-fixture', randomUUID()), cause => cause instanceof ResourceError && cause.kind === 'Invalid');
    await db.exec("create trigger fixture_creation_failure before insert on structured_resource_creations when new.request_id='create-retry' begin select raise(abort,'synthetic receipt failure'); end");
    await assert.rejects(createTemplate(db, 'Retry template', 'create-retry', null));
    assert.equal(db.inTransaction, false); assert.equal((await db.get('select count(*) as n from structured_resources'))?.n, 1);
    assert.equal(await db.get("select resource_id from structured_resource_creations where request_id='create-retry'"), undefined);
    await db.exec('drop trigger fixture_creation_failure');
    const retry = await createTemplate(db, 'Retry template', 'create-retry', null);
    assert.notEqual(retry.id, first.id); assert.equal((await createTemplate(db, 'Retry template', 'create-retry', null)).id, retry.id);
    assert.equal((await db.get('select count(*) as n from structured_resources'))?.n, 2);
    for (const [title, request] of [[' ', 'invalid'], ['🧪'.repeat(121), 'invalid'], ['Valid', ' '], ['Valid', '🧪'.repeat(51)]]) {
      assert.ok(title !== undefined && request !== undefined);
      await assert.rejects(createTemplate(db, title, request, null), cause => cause instanceof ResourceError && cause.kind === 'Invalid');
    }
  });
});
