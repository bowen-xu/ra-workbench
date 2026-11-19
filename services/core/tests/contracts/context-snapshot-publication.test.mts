import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BoundaryFailure} from '../../src/hbs-storage/boundary.mts';
import {AiError} from '../../src/ai/error.mts';
import {fixture, connectionWith, paper, hash, snapshot, key} from './context-snapshot-fixture.mts';

function boundary(value: unknown): value is BoundaryFailure<AiError> {return value instanceof BoundaryFailure && value.failure.error instanceof AiError;}
const sqlError = () => Object.assign(new Error('synthetic private physical failure'), {code: 'SQLITE_IOERR', errno: 10});

test('actual context resources persist and load snapshot rows with SQL null, JSON null and exact integers', async t => {
  const f = await fixture(t), result = await f.publish();
  assert.equal(result.id, snapshot); assert.equal(result.paperId, paper); assert.equal(result.contextHash, hash);
  assert.deepEqual(result.attachments, f.projection.attachments);
  assert.deepEqual(result.items, [...f.projection.items].sort((a, b) => a.id.localeCompare(b.id)));
  const rows = await f.rows(); assert.equal(rows.headers.length, 1); assert.equal(rows.attachments.length, 1); assert.equal(rows.items.length, 3);
  assert.equal(rows.items.find(row => row.context_item_id === 'item')?.table_json, null);
  assert.equal(rows.items.find(row => row.context_item_id === 'json-null')?.table_json, 'null');
  assert.equal(rows.items.find(row => row.context_item_id === 'table')?.table_json, '{"10":9007199254740993,"2":2}');
  assert.equal(f.db.inTransaction, false); assert.equal(f.loaded.filter(path => path !== 'manifest.json').length, 17);
});

test('snapshot reuse requires the same raw witness and this attempt digest without further writes', async t => {
  const f = await fixture(t); await f.publish(); const before = await f.rows(), captured = await f.capture();
  await assert.rejects(f.owner.applySnapshot(f.db, paper, f.projection, captured, null), cause => boundary(cause) && cause.outcome === 'notStarted');
  assert.deepEqual(await f.owner.applySnapshot(f.db, paper, f.projection, captured, hash), captured.existing); assert.deepEqual(await f.rows(), before);
  await f.db.run('update paper_context_items set text_content=?1 where context_item_id=?2', ['changed', 'item']);
  await assert.rejects(f.owner.applySnapshot(f.db, paper, f.projection, captured, hash), cause => boundary(cause) && cause.failure.error.kind === 'InvalidInput' && cause.outcome === 'notStarted');
  assert.equal(f.db.inTransaction, false);
});

test('all original and managed reference owners protect a corrupt referenced snapshot from repair', async t => {
  const f = await fixture(t); await f.publish(); const before = await f.rows();
  const references = [
    ['ai_runs', 'context_snapshot_id', snapshot], ['agent_paper_submission_scopes', 'paper_context_snapshot_id', snapshot],
    ['paper_analysis_workflows', 'context_snapshot_id', snapshot], ['agent_paper_analysis_bindings', 'context_snapshot_id', snapshot],
    ['structured_resource_field_sources', 'source_snapshot_id', snapshot], ['structured_resource_drafts', 'source_snapshot_id', snapshot],
    ['agent_text_read_scopes', 'snapshot_json', JSON.stringify({kind: 'structuredEvidenceRead', snapshotId: snapshot})],
  ] as const;
  for (const [table, column, value] of references) {
    await f.db.run(`insert into ${table}(${column}) values(?1)`, [value]);
    await assert.rejects(f.publish('mismatching-digest'), cause => boundary(cause) && cause.outcome === 'notStarted' && cause.failure.error.message.includes('已引用'));
    assert.deepEqual(await f.rows(), before); await f.db.exec(`delete from ${table}`);
  }
});

test('unreferenced corrupt snapshot repair removes children first and publishes the original projection', async t => {
  const f = await fixture(t); await f.publish();
  await f.db.run("update paper_context_items set text_content='corrupt'");
  const repaired = await f.publish('mismatching-digest');
  assert.deepEqual(repaired.items, [...f.projection.items].sort((a, b) => a.id.localeCompare(b.id)));
  assert.equal((await f.rows()).headers.length, 1); assert.equal(f.db.inTransaction, false);
  assert.deepEqual(await f.db.all('pragma foreign_key_check'), []);
});

test('failed fresh writes roll back every row and retain original write resource diagnostics', async t => {
  const f = await fixture(t); await f.db.exec("create trigger fail_item before insert on paper_context_items begin select raise(ABORT,'synthetic item failure'); end");
  // Original settle_with classifies SourceData failures as source-read, retaining the write resource cause.
  await assert.rejects(f.publish(), cause => boundary(cause) && cause.phase === 'source-read' && cause.outcome === 'rolledBack'
    && cause.failure.cause.kind === 'sourceData' && cause.failure.cause.error.packageKey === key
    && cause.failure.cause.error.resourceId === 'literature.paper-context.snapshot-persist-insert-item');
  assert.deepEqual(await f.rows(), {headers: [], attachments: [], items: []}); assert.equal(f.db.inTransaction, false);
});

test('repair commit remains committed when replacement insert later rolls back', async t => {
  const f = await fixture(t); await f.publish();
  await f.db.exec("create trigger fail_item before insert on paper_context_items begin select raise(ABORT,'synthetic replacement failure'); end");
  await assert.rejects(f.publish('mismatching-digest'), cause => boundary(cause) && cause.phase === 'source-read' && cause.outcome === 'committed');
  assert.deepEqual(await f.rows(), {headers: [], attachments: [], items: []}); assert.equal(f.db.inTransaction, false);
});

test('postcommit load failure reports committed and retains persisted rows and source identity', async t => {
  const f = await fixture(t), captured = await f.capture(); let committed = false;
  const db = connectionWith(f.db, {
    async exec(sql, next) {await next(); if (sql === 'COMMIT') committed = true;},
    prepare(sql, next) {if (committed) throw sqlError(); return next();},
  });
  await assert.rejects(f.owner.applySnapshot(db, paper, f.projection, captured, null), cause => boundary(cause) && cause.phase === 'postcommit-read' && cause.outcome === 'committed'
    && cause.failure.cause.kind === 'sourceData' && cause.failure.cause.error.packageKey === key);
  assert.equal((await f.rows()).headers.length, 1); assert.equal((await f.owner.loadSnapshot(f.db, snapshot)).id, snapshot); assert.equal(f.db.inTransaction, false);
});

test('unknown commit is preserved even after the earlier repair transaction committed', async t => {
  const f = await fixture(t); await f.publish(); const captured = await f.capture(); let commits = 0;
  const db = connectionWith(f.db, {async exec(sql, next) {if (sql === 'COMMIT' && ++commits === 2) throw sqlError(); await next();}});
  await assert.rejects(f.owner.applySnapshot(db, paper, f.projection, captured, 'mismatching-digest'), cause => boundary(cause) && cause.phase === 'commit'
    && cause.outcome === 'unknown' && cause.failure.cause.kind === 'sourceDatabase');
  assert.equal(f.db.inTransaction, true); await f.db.exec('ROLLBACK'); assert.deepEqual(await f.rows(), {headers: [], attachments: [], items: []});
});

test('rollback failure preserves the original write cause plus safe rollback evidence', async t => {
  const f = await fixture(t), captured = await f.capture();
  await f.db.exec("create trigger fail_item before insert on paper_context_items begin select raise(ABORT,'synthetic write failure'); end");
  const db = connectionWith(f.db, {async exec(sql, next) {if (sql === 'ROLLBACK') throw sqlError(); await next();}});
  await assert.rejects(f.owner.applySnapshot(db, paper, f.projection, captured, null), cause => boundary(cause) && cause.outcome === 'unknown'
    && cause.failure.cause.kind === 'sourceData' && cause.rollbackError?.phase === 'rollback');
  assert.equal(f.db.inTransaction, true); await f.db.exec('ROLLBACK'); assert.deepEqual(await f.rows(), {headers: [], attachments: [], items: []});
});

test('both ordinary and managed reference read errors stop before deleting the original snapshot', async t => {
  for (const table of ['ai_runs', 'structured_resource_drafts']) {
    const f = await fixture(t); await f.publish(); const before = await f.rows(); await f.db.exec(`drop table ${table}`);
    await assert.rejects(f.publish('mismatching-digest'), cause => boundary(cause) && cause.phase === 'source-read' && cause.outcome === 'notStarted'
      && cause.failure.cause.kind === 'sourceDatabase');
    assert.deepEqual(await f.rows(), before); assert.equal(f.db.inTransaction, false);
  }
});
