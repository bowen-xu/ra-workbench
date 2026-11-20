// Original hbs_storage/tests.rs assertions, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {mkdtemp, rm} from 'node:fs/promises'; import {tmpdir} from 'node:os'; import {join} from 'node:path';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {NoteDocumentSerde, type NoteDocument} from '../../../src/notes/model.mts'; import {seed as seedNote} from '../../../src/notes/hbs.mts';
import {read, commitWith, parse} from '../../../src/hbs-storage/index.mts'; import {BoundaryError} from '../../../src/hbs-storage/boundary.mts';
import {migrateThrough} from '../notes/hbs-title-fixture.mts';
import * as inspection from './inspection.mts'; import {Sources, commit, seed, preservationSave, preservationRead} from './test-sources.mts';
import {database, sqlite3, openDatabase, migrate, note, request, object, at, value, count} from './fixture.mts'; import {body} from './kernel/fixture.mts';
const PAGE = '00000000-0000-4000-8000-000000000186';
test('notes_use_original_blocks_and_atomic_baseline_with_durable_receipts', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const first = await seedNote(db, PAGE, readShape(NoteDocumentSerde.shape, note()) as NoteDocument);
  const baseline = structuredClone(at(first, 'baseline')), saved = structuredClone(baseline); object(at(saved, 'blocks', 0, 'content', 'items', 0)).text = '外部修改'; const version = at(first, 'version'); assert.equal(typeof version, 'bigint');
  const input = request('one', version as bigint, saved, baseline), result = await commit(db, 'note', PAGE, input);
  assert.deepEqual(at(result, 'snapshot', 'saved'), saved); assert.deepEqual(at(result, 'snapshot', 'baseline'), baseline); assert.equal(await count(db, 'select count(*) from note_blocks where page_id=?1', [PAGE]), 1n);
  assert.deepEqual(await commit(db, 'note', PAGE, input), result); await assert.rejects(commit(db, 'note', PAGE, request('one', version as bigint, baseline, baseline)), /MODEL_REQUEST_ID_REUSED/);
  assert.equal(at(await commit(db, 'note', PAGE, request('stale', version as bigint, baseline, baseline)), 'type'), 'conflict');
  const blockState = await value(db, 'select group_concat(content_json) from note_blocks where page_id=?1', [PAGE]);
  const kept = await commit(db, 'note', PAGE, request('keep', (version as bigint) + 1n, saved, saved)); assert.equal(at(kept, 'snapshot', 'version'), (version as bigint) + 2n);
  assert.equal(await value(db, 'select group_concat(content_json) from note_blocks where page_id=?1', [PAGE]), blockState);
  const bad = structuredClone(saved); object(bad).pageId = 'different'; await assert.rejects(commit(db, 'note', PAGE, request('bad', (version as bigint) + 2n, baseline, bad))); assert.deepEqual(await read(db, 'note', PAGE), at(kept, 'snapshot'));
});
test('migration_upgrade_and_reopen_preserve_receipts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hbs-upgrade-')), path = join(root, 'data.sqlite3'); t.after(() => rm(root, {recursive: true, force: true}));
  let db = await openDatabase(path); await migrateThrough(db, 185); await migrate(db); await db.run("insert into hbs_text_documents(id,revision,content,baseline) values('t',0,'old','old')");
  await commit(db, 'text', 't', request('r', 0n, 'new', 'old')); await db.close(); db = await openDatabase(path); await migrate(db);
  try {const receipt = await commit(db, 'text', 't', request('r', 0n, 'new', 'old')); assert.equal(at(receipt, 'snapshot', 'version'), 1n); assert.equal(at(await read(db, 'text', 't'), 'saved'), 'new');} finally {await db.close();}
});
test('failure_after_note_save_rolls_back_body_baseline_revision_and_receipt', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const before = await seedNote(db, PAGE, readShape(NoteDocumentSerde.shape, note()) as NoteDocument);
  const saved = structuredClone(at(before, 'saved')), baseline = structuredClone(at(before, 'baseline')); object(at(saved, 'blocks', 0, 'content', 'items', 0)).text = 'must roll back';
  const block = object(at(baseline, 'blocks', 0)); block.type = 'managedImage'; block.content = {kind: 'asset', assetId: 'a'.repeat(64), displayName: 'missing', mimeType: 'image/png', caption: ''};
  await assert.rejects(commit(db, 'note', PAGE, request('rollback', at(before, 'version') as bigint, saved, baseline))); assert.deepEqual(await read(db, 'note', PAGE), before);
  assert.equal(await count(db, "select count(*) from hbs_commit_receipts where request_id='rollback'"), 0n);
});
test('structured_authority_uses_real_content_baseline_and_validator', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seed(db, 'synthetic-paper', body()), saved = structuredClone(at(before, 'saved'));
  const fields = at(saved, 'fields'); assert.ok(Array.isArray(fields)); fields[0] = {field: 'research_question', status: 'filled', statements: [{id: 's1', text: 'manual text', epistemicRole: 'uncertain', evidenceItemIds: []}]};
  const result = await commit(db, 'structured', id, request('s', at(before, 'version') as bigint, saved, at(before, 'baseline'))); assert.deepEqual(at(result, 'snapshot', 'saved'), saved);
  const raw = await value(db, 'select content_json from structured_resources where id=?1', [id]); assert.equal(typeof raw, 'string'); assert.deepEqual(parse(raw as string), saved);
  await assert.rejects(commitWith(Sources.rejecting({kind: 'wrong'}), db, 'structured', id, request('invalid', at(result, 'snapshot', 'version') as bigint, {kind: 'wrong'}, saved)), error => {assert.ok(BoundaryError.isStatic(error, (value): value is string => typeof value === 'string')); assert.ok(String(error.intoStatic()).includes('MODEL_INVALID_DOCUMENT')); return true;});
  assert.deepEqual(await read(db, 'structured', id), at(result, 'snapshot')); const inspected = await inspection.read(db, 'structured', id); assert.equal(at(inspected, 'storage', 'S', 0, 'table'), 'structured_resources');
  const snapshot = at(result, 'snapshot'), checkpoint = {format: 1n, kind: 'structured', observed: snapshot, content: at(snapshot, 'saved'), ancestor: at(snapshot, 'saved'), baselineAncestor: at(snapshot, 'baseline'), ordinary: []};
  await preservationSave(db, 'structured', id, checkpoint); assert.deepEqual(await preservationRead(db, 'structured', id), checkpoint);
});
