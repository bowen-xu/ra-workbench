// Original hbs_storage/production_tests.rs Core note assertions, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {readShape, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {NoteDocumentSerde, type NoteDocument} from '../../../src/notes/model.mts';
import {seed as seedNote, synchronizeNavigationIfSettled} from '../../../src/notes/hbs.mts';
import {read as readPageState} from '../../../src/notes/text-change-set.mts';
import {deferredTransaction} from '../../../src/notes/transaction.mts';
import {read} from '../../../src/hbs-storage/index.mts';
import {commit} from './test-sources.mts';
import {database, note, request, at, object} from './fixture.mts';
test('inactive_note_cannot_use_a_baseline_only_write_to_bypass_lifecycle', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const id = '00000000-0000-4000-8000-000000000186', before = await seedNote(db, id, readShape(NoteDocumentSerde.shape, note()) as NoteDocument);
  await db.run("update note_pages set status='trashed',trashed_at='now' where id=?1", [id]); await assert.rejects(commit(db, 'note', id, request('inactive', at(before, 'version') as bigint, at(before, 'saved'), at(before, 'baseline'))), /^Error: MODEL_RESOURCE_INACTIVE/); assert.deepEqual(await read(db, 'note', id), before);
});
test('navigation_never_accepts_an_outstanding_hbs_body_candidate', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const id = '00000000-0000-4000-8000-000000000186', initial = await seedNote(db, id, readShape(NoteDocumentSerde.shape, note()) as NoteDocument), candidate = structuredClone(at(initial, 'saved'));
  object(at(candidate, 'blocks', 0, 'content', 'items', 0)).text = 'unreviewed body'; const pending = at(await commit(db, 'note', id, request('generate-body', at(initial, 'version') as bigint, candidate, at(initial, 'baseline'))), 'snapshot');
  let before = await readPageState(db, id); const after = structuredClone(before), block = after.document.blocks[0]; assert.ok(block); object(block.props).navigation = 'changed';
  await deferredTransaction(db, tx => synchronizeNavigationIfSettled(tx, before, after)); assert.deepEqual(at(await read(db, 'note', id), 'baseline'), at(initial, 'baseline'));
  await commit(db, 'note', id, request('keep-body', at(pending, 'version') as bigint, at(pending, 'saved'), at(pending, 'saved'))); before = await readPageState(db, id);
  await deferredTransaction(db, tx => synchronizeNavigationIfSettled(tx, before, after)); const expected = {...after.document, title: after.title}; assert.deepEqual(at(await read(db, 'note', id), 'baseline'), writeShape(NoteDocumentSerde.shape, expected));
});
