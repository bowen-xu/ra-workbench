import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {projectionRuntimeFor} from '../../src/notes/catalog/text-projection.mts';
import {NoteProjectionRuntimeError} from '../../src/notes/catalog/node-runtime.mts';

test('original SQL fixture uses actual projection callbacks and exact mixed integers', async () => {
  const db = await openFixtureConnection();
  try {
    assert.equal((await db.get("SELECT ra_note_fold_v1('Alpha') AS folded"))?.folded, 'alpha');
    assert.equal((await db.get('SELECT CAST(9007199254740993 AS INTEGER) AS exact'))?.exact, 9007199254740993n);
    assert.equal((await db.get('SELECT 1 AS small'))?.small, 1);
    const key = (await db.get("SELECT ra_note_sort_key_v1('章10') AS key"))?.key;
    assert.ok(key instanceof Uint8Array); assert.equal(Buffer.compare(key, projectionRuntimeFor(db).collation.sortKey('章10')), 0);
    assert.ok(Buffer.compare(projectionRuntimeFor(db).collation.sortKey('章2'), key) < 0);
  } finally {await db.close();}
});
test('original SQL fixture releases its runtime after native SQL teardown', async t => {
  const db = await openFixtureConnection(), runtime = projectionRuntimeFor(db);
  assert.equal(runtime.text.fold('Beta'), 'beta');
  await db.close(); assert.equal(db.open, false);
  t.after(() => assert.throws(() => runtime.text.fold('Beta'), cause => cause instanceof NoteProjectionRuntimeError && cause.code === 'note_query_runtime_closed'));
});
test('independent original fixture connections retain separate projection lifetimes', async () => {
  const first = await openFixtureConnection(), second = await openFixtureConnection();
  try {
    assert.notEqual(projectionRuntimeFor(first), projectionRuntimeFor(second));
    await first.close();
    assert.equal((await second.get("SELECT ra_note_fold_v1('Gamma') AS folded"))?.folded, 'gamma');
  } finally {if (first.open) await first.close(); if (second.open) await second.close();}
});

test('original SQL fixture preserves the native callback close API', async () => {
  const db = await openFixtureConnection();
  await new Promise<void>((resolve, reject) => {
    const returned = db.close(function (cause) {
      assert.equal(this, db);
      if (cause) reject(cause); else resolve();
    });
    assert.equal(returned, db);
  });
  assert.equal(db.open, false);
});

test('callback and Promise close observers share completed SQL and projection teardown', async () => {
  const db=await openFixtureConnection(),runtime=projectionRuntimeFor(db);
  const pending=db.close();
  const callbacks=Array.from({length:2},()=>new Promise<void>((resolve,reject)=>{
    const returned=db.close(function(error){
      try {assert.equal(this,db);if(error)throw error;assert.equal(db.open,false);assert.throws(()=>runtime.text.fold('closed'),cause=>cause instanceof NoteProjectionRuntimeError&&cause.code==='note_query_runtime_closed');resolve();}
      catch(cause){reject(cause);}
    });
    assert.equal(returned,db);
  }));
  await pending;await Promise.all(callbacks);
});
