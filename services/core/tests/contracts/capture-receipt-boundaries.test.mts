import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {decodeJsonValue, JsonWireError, jsonErrorDiagnostic} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decodeReceipt} from '../../src/runtime-plugins/literature-browser-capture/execute.mts';
import {run} from '../../src/runtime-plugins/literature-browser-capture/execute/transaction.mts';
import {CaptureFailure} from '../../src/runtime-plugins/literature-browser-capture/failure.mts';
import {Database} from '../../src/data-interface/database.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {SaveOutcome} from '../../src/runtime-plugins/literature-catalog/save.mts';

async function database(t: TestContext) {const db = await sqlite3.open(':memory:'); t.after(async () => {await db.close();}); await db.exec('create table receipts(id text primary key,value text)'); return db;}

test('capture receipts retain exact JSON and use the shared safe diagnostic location', () => {
  assert.deepEqual(decodeReceipt('{"id":18446744073709551615,"value":"synthetic"}'), {id: 18446744073709551615n, value: 'synthetic'});
  const source = '{\n "private-synthetic-key": }';
  let diagnostic;
  try {decodeJsonValue(Buffer.from(source));} catch (error) {assert.ok(error instanceof JsonWireError); diagnostic = jsonErrorDiagnostic(error);}
  assert.ok(diagnostic); assert.ok(diagnostic.line > 0); assert.ok(diagnostic.column > 0);
  assert.throws(() => decodeReceipt(source), error => {
    assert.ok(error instanceof CaptureFailure); assert.equal(error.kind, 'Technical');
    assert.equal(error.original, `capture_receipt_json_invalid; line=${diagnostic.line}; column=${diagnostic.column}`);
    assert.ok(!error.message.includes('private-synthetic-key')); return true;
  });
});

test('capture transaction returns the original typed result and rolls back a refused receipt', async t => {
  const db = await database(t), owner = Database.forCompatibilityFixture(db);
  await using guard = await owner.lock();
  const result = {id: 'synthetic', count: 18446744073709551615n};
  assert.equal(await run(guard, async sql => {await sql.run('insert into receipts values(?1,?2)', ['first', 'synthetic']); return result;}), result);
  const refusal = new CaptureFailure('Conflict');
  await assert.rejects(run(guard, async sql => {await sql.run('insert into receipts values(?1,?2)', ['second', 'synthetic']); throw refusal;}), error => error === refusal);
  assert.deepEqual(await db.all('select id from receipts order by id'), [{id: 'first'}]); assert.equal(db.inTransaction, false);
});

test('unconfirmed capture rollback reports unknown and requests recovery on the same guard', async t => {
  const db = await database(t), owner = Database.forCompatibilityFixture(db);
  await using guard = await owner.lock();
  const recover = t.mock.method(guard, 'requireRecovery'), exec = db.exec.bind(db);
  const refused = t.mock.method(db, 'exec', async (sql: string) => {if (sql === 'ROLLBACK') throw new Error('synthetic rollback refused'); return exec(sql);});
  await assert.rejects(run(guard, async sql => {await sql.run('insert into receipts values(?1,?2)', ['uncertain', 'synthetic']); throw new CaptureFailure('Conflict');}), error => {
    assert.ok(error instanceof CaptureFailure); assert.equal(error.kind, 'Unknown'); assert.ok(error.rollback instanceof SafeDatabaseError); return true;
  });
  assert.equal(recover.mock.callCount(), 1); assert.equal(db.inTransaction, true);
  refused.mock.restore(); await db.exec('ROLLBACK'); assert.equal((await db.all('select id from receipts')).length, 0);
});

test('capture HTTP failure projection retains available native identities and safe save diagnostics', () => {
  const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'storage_error', 'synthetic failure');
  error.packageKey = 'a'.repeat(64); error.instanceId = 'instance'; error.requestId = 'request'; error.exitCode = 7;
  error.saveOutcome = SaveOutcome.Unknown; error.saveDatabaseError = SafeDatabaseError.sql('browser-capture', new Error('PRIVATE_SQL_CAUSE'));
  const value = new CaptureFailure('Native', error).response(), wire = error.toJSON();
  assert.deepEqual(value, {error: 'storage_error', message: String(error), packageKey: error.packageKey, instanceId: 'instance', requestId: 'request', exitCode: 7, saveOutcome: wire.saveOutcome, database: wire.saveDatabaseError});
  assert.ok(!JSON.stringify(value).includes('PRIVATE_SQL_CAUSE'));
  assert.deepEqual(new CaptureFailure('Native', NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'not_found', 'synthetic missing')).response(), {error: 'not_found', message: 'not_found: synthetic missing'});
});
