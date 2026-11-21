/** Original resource_template.rs five tests, with canonical and legacy serde. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {PaperTemplateSnapshotSerde, paperTemplateRefId, paperTemplateRefRevision} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {fromJson} from '../../serde-value.mts';
import type {JsonEncodeValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {validSnapshot} from '../../../../src/ai/paper-template.mts';
import {context, insertRun, loadRun} from '../../../../src/ai/resource-template.mts';
import {TemplateFacts} from '../../../../src/ai/template-facts.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
const snapshot = (value: JsonEncodeValue) => fromJson(PaperTemplateSnapshotSerde, value);
test('global_template_snapshot_has_its_own_identity_not_a_portrait_candidate', () => {
  const value = {templateResourceId: 'template-object', templateResourceRevision: 3n, fields: [{id: 'question', title: '问题', question: '本文回应什么问题？', claimIds: []}]};
  const decoded = snapshot(structuredClone(value)); assert.ok(validSnapshot(decoded)); assert.equal(paperTemplateRefId(decoded.reference), 'template-object');
  assert.equal(paperTemplateRefRevision(decoded.reference), 3n); assert.ok('templateResourceId' in decoded.reference); assert.deepEqual(writeShape(PaperTemplateSnapshotSerde.shape, decoded), value);
});
test('legacy_snapshot_identity_round_trips_without_rewriting_history', () => {
  const value = {portraitCandidateId: 'old-candidate', portraitRevision: 2n, fields: [{id: 'method', title: '方法', question: '采用什么方法？', claimIds: ['mode_formal']}]};
  const decoded = snapshot(structuredClone(value)); assert.ok('portraitCandidateId' in decoded.reference); assert.deepEqual(writeShape(PaperTemplateSnapshotSerde.shape, decoded), value);
});
test('snapshots_reject_mixed_partial_and_unknown_identity_fields', () => {
  const base = {templateResourceId: 'template', templateResourceRevision: 1n, fields: [{id: 'question', title: '问题', question: '什么问题？', claimIds: []}]};
  assert.throws(() => snapshot({...structuredClone(base), portraitCandidateId: 'portrait', portraitRevision: 2n}));
  const partial = structuredClone(base); assert.ok(Reflect.deleteProperty(partial, 'templateResourceRevision')); assert.throws(() => snapshot(partial));
  assert.throws(() => snapshot({...base, extra: true}));
});
test('migrated_store_reports_managed_resources_to_template_policy', async () => {
  const db = await openFixtureConnection(); try {
    assert.equal(await new TemplateFacts(db).managedResources(), false); await migrate(db); assert.equal(await new TemplateFacts(db).managedResources(), true);
  } finally {await db.close();}
});
test('freezes_canonical_template_revision_independently_of_legacy_snapshot_table', async () => {
  const db = await openFixtureConnection(); try {
    await db.exec('create table ai_resource_template_runs(run_id text primary key,paper_id text,template_id text,template_revision integer,selection_revision integer,template_json text);');
    const template = snapshot({templateResourceId: 'template', templateResourceRevision: 4n, fields: [{id: 'result', title: '结果', question: '得到什么结果？', claimIds: []}]});
    const frozen = context('paper', 7n, template); await db.exec('BEGIN'); await insertRun(db, 'run', frozen); await db.exec('COMMIT');
    const restored = await loadRun(db, 'run'); assert.ok(restored); assert.equal(restored.selectionRevision, 7n); assert.ok(restored.paperTemplate);
    assert.equal(paperTemplateRefRevision(restored.paperTemplate.reference), 4n); assert.equal(await loadRun(db, 'another-run'), null);
  } finally {await db.close();}
});
