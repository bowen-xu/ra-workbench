/** Original context/response and files/checkpoints/decisions tests: all exact DTO/counter/receipt mutations. */
import test from 'node:test'; import assert from 'node:assert/strict'; import {createHash} from 'node:crypto';
import {matchesContext} from '../../../../src/runtime-plugins/writing-projects/context/response.mts';
import {recordMatches, planMatches} from '../../../../src/runtime-plugins/writing-projects/files/checkpoints/decisions.mts';
import type {ContextInput, ContextDecision, WritingContextRequest} from '@research-assistant/workbench-backend-sdk/writing-context';
import {DocumentCheckpointSerde, type CheckpointRecord, type CheckpointWrite, type CheckpointPlan} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
test('materialized_source_cannot_replace_scope_basis_or_full_byte_counter', () => {
  const id = '00000000-0000-0000-0000-000000000000';
  const source: ContextText = {kind: 'manuscript', sourceId: `writing:${digest(`${id}/main.tex`)}`, resourceId: 'main.tex', revision: `sha256:${digest('disk')}`, text: 'disk', anchor: Buffer.from(encodeCanonicalJsonValue({manuscriptId: id, diskSha256: 'a'.repeat(64), bufferRevision: null, startUtf16: null, endUtf16: null})).toString()};
  const input: ContextInput = {phase: 'materialize', manuscriptId: id, file: {relativePath: 'main.tex', expectedDiskSha256: 'a'.repeat(64), buffer: null, selection: null}, disk: 'disk', diskHash: 'a'.repeat(64), usedBytes: 3n};
  const result = (item: ContextText, usedBytes = 7n): ContextDecision => ({phase: 'materialized', source: item, usedBytes});
  assert.equal(matchesContext(input, result(structuredClone(source))), true); assert.equal(matchesContext(input, result(structuredClone(source), 4n)), false);
  assert.equal(matchesContext(input, result({...source, resourceId: 'other.tex'})), false); assert.equal(matchesContext(input, result({...source, anchor: '{}'})), false); assert.equal(matchesContext(input, result({...source, revision: 'sha256:another'})), false);
});
test('current_file_cannot_replace_the_actual_manuscript_path_or_disk_basis', () => {
  const manuscriptId = '00000000-0000-0000-0000-000000000000', input: ContextInput = {phase: 'currentFile', manuscriptId, relativePath: 'main.tex', rows: {rows: [[{kind: 'text', value: 'a'.repeat(64)}]]}}, request: WritingContextRequest = {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: 'a'.repeat(64), buffer: null, selection: null}]};
  const file = request.files[0]; assert.ok(file);
  assert.equal(matchesContext(input, {phase: 'currentFile', request: structuredClone(request)}), true); let changed: WritingContextRequest = {...request, files: [{...file, relativePath: 'other.tex'}]}; assert.equal(matchesContext(input, {phase: 'currentFile', request: changed}), false);
  changed = {...request, manuscriptId: '00000000-0000-0000-0000-000000000001'}; assert.equal(matchesContext(input, {phase: 'currentFile', request: changed}), false); changed = {...request, files: [{...file, expectedDiskSha256: 'b'.repeat(64)}]}; assert.equal(matchesContext(input, {phase: 'currentFile', request: changed}), false);
});
function record(): CheckpointRecord {return {revision: 1n, checkpoint: {schemaVersion: 1, manuscriptId: 'synthetic', relativePath: 'main.tex', version: 2n, content: 'original', reviewBaseline: 'baseline', savedSha256: 'a'.repeat(64), savedVersion: 1n, operations: [], saveIntent: null, editorReceipt: null}};}
test('native_read_cannot_hide_an_existing_checkpoint_or_replace_its_data_and_revision', () => {
  const original = record(), rows: DataRows = {rows: [[{kind: 'integer', value: 1n}, {kind: 'text', value: Buffer.from(DocumentCheckpointSerde.encode(original.checkpoint)).toString()}]]};
  assert.equal(recordMatches(rows, original), true); assert.equal(recordMatches(rows, null), false); let changed = {...original, revision: 2n}; assert.equal(recordMatches(rows, changed), false); changed = {...original, checkpoint: {...original.checkpoint, content: 'different'}}; assert.equal(recordMatches(rows, changed), false); const absent = {rows: []}; assert.equal(recordMatches(absent, null), true); assert.equal(recordMatches(absent, original), false);
});
test('core_storage_binding_preserves_idempotent_receipts_and_rejects_a_forged_cas_counter', () => {
  const current = record(), checkpoint = {...current.checkpoint, version: current.checkpoint.version + 1n, content: current.checkpoint.content + ' input'}; const write: CheckpointWrite = {expectedRevision: 1n, checkpoint: structuredClone(checkpoint)}, plan: CheckpointPlan = {write: structuredClone(write), record: {revision: 2n, checkpoint}, writeRequired: true};
  assert.equal(planMatches(write, current, plan), true); assert.equal(planMatches(write, current, {...plan, record: {...plan.record, revision: 3n}}), false); const wrongExpected = {...write, expectedRevision: null}; assert.equal(planMatches(wrongExpected, current, {...plan, write: wrongExpected}), false); const replay = {...plan, writeRequired: false}, receipt = structuredClone(plan.record); assert.equal(planMatches(write, receipt, replay), true); assert.equal(planMatches(write, null, replay), false);
});
