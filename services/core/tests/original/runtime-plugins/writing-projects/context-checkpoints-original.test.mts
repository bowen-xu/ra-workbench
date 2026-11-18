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
  const input: ContextInput = {kind: 'materialize', manuscriptId: id, file: {relativePath: 'main.tex', expectedDiskSha256: 'a'.repeat(64), buffer: null, selection: null}, disk: 'disk', diskHash: 'a'.repeat(64), usedBytes: 3n};
  const result = (item: ContextText, usedBytes = 7n): ContextDecision => ({kind: 'materialized', source: item, usedBytes});
  assert.equal(matchesContext(input, result(structuredClone(source))), true); assert.equal(matchesContext(input, result(structuredClone(source), 4n)), false);
  assert.equal(matchesContext(input, result({...source, resourceId: 'other.tex'})), false); assert.equal(matchesContext(input, result({...source, anchor: '{}'})), false); assert.equal(matchesContext(input, result({...source, revision: 'sha256:another'})), false);
});
test('current_file_cannot_replace_the_actual_manuscript_path_or_disk_basis', () => {
  const manuscriptId = '00000000-0000-0000-0000-000000000000', input: ContextInput = {kind: 'currentFile', manuscriptId, relativePath: 'main.tex', rows: {rows: [[{kind: 'text', value: 'a'.repeat(64)}]]}}, request: WritingContextRequest = {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: 'a'.repeat(64), buffer: null, selection: null}]};
  assert.equal(matchesContext(input, {kind: 'currentFile', request: structuredClone(request)}), true); let changed = structuredClone(request); changed.files[0]!.relativePath = 'other.tex'; assert.equal(matchesContext(input, {kind: 'currentFile', request: changed}), false);
  changed = structuredClone(request); changed.manuscriptId = '00000000-0000-0000-0000-000000000001'; assert.equal(matchesContext(input, {kind: 'currentFile', request: changed}), false); changed = structuredClone(request); changed.files[0]!.expectedDiskSha256 = 'b'.repeat(64); assert.equal(matchesContext(input, {kind: 'currentFile', request: changed}), false);
});
function record(): CheckpointRecord {return {revision: 1n, checkpoint: {schemaVersion: 1n, manuscriptId: 'synthetic', relativePath: 'main.tex', version: 2n, content: 'original', reviewBaseline: 'baseline', savedSha256: 'a'.repeat(64), savedVersion: 1n, operations: [], saveIntent: null, editorReceipt: null}};}
test('native_read_cannot_hide_an_existing_checkpoint_or_replace_its_data_and_revision', () => {
  const original = record(), rows: DataRows = {rows: [[{kind: 'integer', value: 1n}, {kind: 'text', value: Buffer.from(DocumentCheckpointSerde.encode(original.checkpoint)).toString()}]]};
  assert.equal(recordMatches(rows, original), true); assert.equal(recordMatches(rows, null), false); let changed = structuredClone(original); changed.revision = 2n; assert.equal(recordMatches(rows, changed), false); changed = structuredClone(original); changed.checkpoint.content = 'different'; assert.equal(recordMatches(rows, changed), false); const absent = {rows: []}; assert.equal(recordMatches(absent, null), true); assert.equal(recordMatches(absent, original), false);
});
test('core_storage_binding_preserves_idempotent_receipts_and_rejects_a_forged_cas_counter', () => {
  const current = record(), checkpoint = structuredClone(current.checkpoint); checkpoint.version++; checkpoint.content += ' input'; const write: CheckpointWrite = {expectedRevision: 1n, checkpoint: structuredClone(checkpoint)}, plan: CheckpointPlan = {write: structuredClone(write), record: {revision: 2n, checkpoint}, writeRequired: true};
  assert.equal(planMatches(write, current, plan), true); plan.record.revision = 3n; assert.equal(planMatches(write, current, plan), false); plan.record.revision = 2n; write.expectedRevision = null; plan.write = structuredClone(write); assert.equal(planMatches(write, current, plan), false); write.expectedRevision = 1n; plan.write = structuredClone(write); plan.writeRequired = false; const receipt = structuredClone(plan.record); assert.equal(planMatches(write, receipt, plan), true); assert.equal(planMatches(write, null, plan), false);
});
