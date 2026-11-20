import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject as agentObject} from '@research-assistant/agent-core/primitives';
import {field, parseJson} from '../../src/ai/sql-values.mts';
import {jsonField, jsonParse} from '../../src/notes/sql-values.mts';
import {CaptureRequest} from '../../src/browser-connector/request.mts';
import {replaceSemanticLinks} from '../../src/notes/document-repository/links.mts';
import {createPageFrom} from '../../src/notes/page-repository.mts';
import {saveDocumentFrom} from '../../src/notes/document-repository.mts';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';

test('Core and Agent share decoded object access without changing missing-field semantics', () => {
  assert.equal(agentObject, isJsonObject);
  for (const decode of [parseJson, jsonParse]) {
    const value = decode('{"revision":18446744073709551615,"none":null,"array":[1]}');
    assert.equal(field(value, 'revision'), 18446744073709551615n);
    assert.equal(jsonField(value, 'none'), null);
    assert.equal(field(value, 'missing'), undefined);
    assert.equal(jsonField(value, 'missing'), undefined);
    for (const scalar of [null, [], 1n, false, 'value']) {
      assert.equal(field(scalar, 'revision'), undefined);
      assert.equal(jsonField(scalar, 'revision'), undefined);
    }
  }
});

test('browser observations retain owned payload and original absent session boundary', () => {
  const payload = parseJson('{"sessionID":"synthetic-session","future":18446744073709551615}');
  const bytes = Buffer.from('synthetic');
  const [snapshot, retained] = new CaptureRequest('saveSnapshot', payload, null, null, bytes).intoInput('receiver');
  assert.equal(snapshot.kind, 'snapshot');
  if (snapshot.kind !== 'snapshot') throw new Error('snapshot observation expected');
  assert.equal(snapshot.payload, payload);
  assert.equal(retained, bytes);
  for (const value of [payload, [], null, {sessionID: 1n}]) {
    const [observation] = new CaptureRequest('sessionStatus', value, null, null, bytes).intoInput('receiver');
    assert.deepEqual(observation, {kind: 'sessionStatus', scope: 'receiver', sessionId: value === payload ? 'synthetic-session' : ''});
  }
});

test('semantic link refresh retains opaque wide values, own prototype key and identity', async context => {
  const db = await migratedConnection(context);
  const page = await createPageFrom(db, {title: 'Synthetic links', parentPageId: null, parentBlockPosition: null});
  const blocks = [{id: 'block', type: 'paragraph', props: {}, children: [], content: {kind: 'inline', items: [
    {type: 'mention', targetKind: 'paper', targetId: 'paper', labelSnapshot: 'updated'},
  ]}}];
  await saveDocumentFrom(db, {document: {...page.document, blocks}, expectedRevision: page.page.revision, saveReason: 'manual'});
  const prior = await db.get('select id,created_at from note_links where source_page_id=?1', [page.page.id]);
  assert.ok(prior !== undefined && typeof prior.id === 'string');
  await db.run('update note_links set target_snapshot_json=?1 where id=?2',
    ['{"labelSnapshot":"old","opaque":18446744073709551615,"__proto__":{"retained":true}}', prior.id]);
  await replaceSemanticLinks(db, page.page.id, blocks);
  const row = await db.get('select id,created_at,target_snapshot_json from note_links where id=?1', [prior.id]);
  assert.ok(row !== undefined && typeof row.target_snapshot_json === 'string');
  assert.equal(row.id, prior.id); assert.equal(row.created_at, prior.created_at);
  const saved = decodeJsonValue(Buffer.from(row.target_snapshot_json));
  assert.ok(isJsonObject(saved));
  assert.equal(saved.opaque, 18446744073709551615n);
  assert.equal(saved.labelSnapshot, 'updated'); assert.equal(saved.quoteSnapshot, '');
  assert.equal(Object.hasOwn(saved, '__proto__'), true);
  assert.deepEqual(saved.__proto__, {retained: true});
  await db.run('update note_links set target_snapshot_json=?1 where id=?2', ['[]', prior.id]);
  await assert.rejects(replaceSemanticLinks(db, page.page.id, blocks), /无法无损更新/);
  const unchanged = await db.get('select target_snapshot_json from note_links where id=?1', [prior.id]);
  assert.equal(unchanged?.target_snapshot_json, '[]');
});
