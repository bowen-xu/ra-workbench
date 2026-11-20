// Original hbs_storage/preservation_tests.rs assertions, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {mkdtemp, rm} from 'node:fs/promises'; import {tmpdir} from 'node:os'; import {join} from 'node:path';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {NoteDocumentSerde, type NoteDocument} from '../../../src/notes/model.mts'; import {seed as seedNote} from '../../../src/notes/hbs.mts';
import {NoteAssetManager, importNoteAssetAt} from '../../../src/notes/assets.mts';
import {read, parse} from '../../../src/hbs-storage/index.mts'; import * as inspection from './inspection.mts'; import {clear} from '../../../src/hbs-storage/preservation.mts';
import {migrateThrough} from '../notes/hbs-title-fixture.mts';
import {commit, preservationRead, preservationSave} from './test-sources.mts';
import {database, sqlite3, openDatabase, migrate, note, request, at, object, count, type JsonValue} from './fixture.mts';
function checkpoint(kind: string, snapshot: JsonValue, content: JsonValue): JsonValue {return {format: 1n, kind, observed: snapshot, content, ancestor: at(snapshot, 'saved'), baselineAncestor: at(snapshot, 'baseline'), ordinary: []};}
test('upgrade_189_and_reopen_keep_preservation_even_when_s_rejects_save', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hbs-preservation-')), path = join(root, 'data.sqlite3'); t.after(() => rm(root, {recursive: true, force: true}));
  let db = await openDatabase(path); await migrateThrough(db, 189); await db.run("insert into hbs_text_documents(id,content,baseline) values('t','saved','base')"); await migrate(db);
  const before = await read(db, 'text', 't'), candidate = checkpoint('text', before, 'edited new survives');
  assert.equal(at(await preservationSave(db, 'text', 't', candidate), 'revision'), 1n); assert.equal(at(await commit(db, 'text', 't', request('conflict', 99n, 'candidate', 'base')), 'type'), 'conflict'); assert.deepEqual(await read(db, 'text', 't'), before);
  await db.close(); db = await openDatabase(path); await migrate(db);
  try {assert.deepEqual(await preservationRead(db, 'text', 't'), candidate); assert.equal(at(await preservationSave(db, 'text', 't', candidate), 'revision'), 2n);
    const bad = structuredClone(candidate); object(bad).kind = 'note'; await assert.rejects(preservationSave(db, 'text', 't', bad)); assert.deepEqual(await preservationRead(db, 'text', 't'), candidate);
    const inspected = await inspection.read(db, 'text', 't'); assert.equal(at(inspected, 'storage', 'S', 0, 'rows', 0, 'content'), 'saved'); assert.equal(typeof at(inspected, 'storage', 'S′', 0, 'rows', 0, 'checkpoint_json'), 'string');
  } finally {await db.close();}
});
test('saved_candidate_review_origin_survives_reopen_and_rejects_invalid_update', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hbs-review-origin-')), path = join(root, 'data.sqlite3'); t.after(() => rm(root, {recursive: true, force: true}));
  let db = await openDatabase(path); await migrate(db); await db.run("insert into hbs_text_documents(id,content,baseline) values('t','91%','80%')");
  const snapshot = await read(db, 'text', 't'), value = checkpoint('text', snapshot, '91%'); object(value).reviewAncestor = '85%'; await preservationSave(db, 'text', 't', value);
  const bad = structuredClone(value); object(bad).reviewAncestor = {invalid: 'text document'}; await assert.rejects(preservationSave(db, 'text', 't', bad)); assert.deepEqual(await preservationRead(db, 'text', 't'), value);
  await db.close(); db = await openDatabase(path); await migrate(db); try {assert.deepEqual(await preservationRead(db, 'text', 't'), value);} finally {await db.close();}
});
test('note_preservation_pins_real_assets_and_failed_update_rolls_back', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const id = '00000000-0000-4000-8000-000000000186', before = await seedNote(db, id, readShape(NoteDocumentSerde.shape, note()) as NoteDocument);
  const directory = await mkdtemp(join(tmpdir(), 'hbs-preserved-assets-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const asset = await importNoteAssetAt(db, directory, new NoteAssetManager(), {displayName: 'candidate.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('candidate')});
  const content = note(), block = object(at(content, 'blocks', 0)); block.type = 'file'; block.content = {kind: 'asset', assetId: asset.id, displayName: 'candidate.txt', mimeType: 'text/plain', caption: 'only in S-prime'};
  const candidate = checkpoint('note', before, content); await preservationSave(db, 'note', id, candidate);
  assert.equal(await count(db, "select count(*) from content_object_references where owner_kind='hbs_preservation' and content_sha256=?1", [asset.id]), 1n);
  const bad = structuredClone(candidate); object(at(bad, 'content', 'blocks', 0, 'content')).assetId = 'c'.repeat(64); await assert.rejects(preservationSave(db, 'note', id, bad)); assert.deepEqual(await preservationRead(db, 'note', id), candidate); assert.deepEqual(await read(db, 'note', id), before);
  const inspected = await inspection.read(db, 'note', id); assert.equal(at(inspected, 'storage', 'S', 1, 'table'), 'note_blocks'); const raw = at(inspected, 'storage', 'S', 1, 'rows', 0, 'content_json'); assert.equal(typeof raw, 'string'); assert.deepEqual(parse(raw as string), at(note(), 'blocks', 0, 'content'));
  await clear(db, 'note', id); assert.equal(await preservationRead(db, 'note', id), null); assert.equal(await count(db, 'select count(*) from hbs_preservation_assets'), 0n);
});
