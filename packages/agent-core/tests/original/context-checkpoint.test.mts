// Full original context/checkpoint_tests.rs assertions, c54f796; execute after whole-source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {ContextCheckpointSerde, StoredMessageSerde, requireCheckpointCompatible, restoreMessages, restoreOpaqueMessages,
  restoreProviderWindowTail, restoreResetWindow, restoreTextWindow, storeMessages, validateContextCheckpoint} from '../../src/context/checkpoint.mts';
import type {ContextCheckpoint, StoredMessage} from '../../src/context/checkpoint.mts';
import {CompactionFailure} from '../../src/context/compaction-strategy.mts';
import type {ModelMessage} from '../../src/model/types.mts';
import {uuid} from './projection-fixture.mts';
type Mutable<T> = T extends readonly (infer U)[] ? Mutable<U>[] : T extends object ? {-readonly [K in keyof T]: Mutable<T[K]>} : T;
function mutable<T>(value: T): Mutable<T> {return structuredClone(value) as Mutable<T>;}
function checkpoint(): Mutable<ContextCheckpoint> {
  return {schema_version: 1, window_id: uuid(1), conversation_id: uuid(2), turn_id: uuid(3), source_watermark: 7n,
    previous_window_id: null, binding: {model: {providerId: 'fixture', modelId: 'model', revision: 'v1'},
      strategy_id: 'fixture.text', state_schema: 1, kind: 'text_summary'}, credential_scope_id: null,
    phase: 'pre_turn', output: {kind: 'text_summary', value: 'progress; evidence:paper/1/page/3'}, retained: [], canonical_context: null};
}
const noImages = (): null => null;
const roundtrip = (value: ContextCheckpoint): Mutable<ContextCheckpoint> => mutable(ContextCheckpointSerde.decode(ContextCheckpointSerde.encode(value)));
const validate = (value: ContextCheckpoint, max = 8192n): void => validateContextCheckpoint(value, max);
const failure = (code: CompactionFailure['code'], action: () => unknown): void => {assert.throws(action, error => error instanceof CompactionFailure && error.code === code);};
const user = (text: string): ModelMessage => ({kind: 'user', content: [{kind: 'text', text}], sourceItemId: null});
function midTurn(): Mutable<ContextCheckpoint> {
  const saved = checkpoint(); saved.schema_version = 2; saved.phase = 'mid_turn';
  saved.retained = mutable(storeMessages([user('earlier user'), user('last real user')]));
  saved.canonical_context = {before_retained: 1n, messages: mutable(storeMessages([user('frozen project rules and exact loaded skill body')]))}; return saved;
}
test('roundtrip_retains_multimodal_input_and_tool_pairs_without_binary_copy', () => {
  const image = new TextEncoder().encode('original image bytes');
  const messages: ModelMessage[] = [{kind: 'user', sourceItemId: null, content: [{kind: 'text', text: 'evidence'}, {kind: 'image', mediaType: 'image/png', bytes: image}]},
    {kind: 'assistant', phase: null, content: [], toolCalls: [{namespace: null, rawArgumentsJson: null, callId: 'call_1', name: 'read', arguments: {page: 3n}}]},
    {kind: 'toolResult', callId: 'call_1', content: 'verified evidence', isError: false}];
  const saved = checkpoint(); saved.retained = mutable(storeMessages(messages)); validate(saved);
  const encoded = ContextCheckpointSerde.encode(saved); assert.ok(!new TextDecoder().decode(encoded).includes('original image bytes'));
  const decoded = ContextCheckpointSerde.decode(encoded); assert.deepEqual(decoded, saved);
  const hash = bytesToHex(sha256(image)), restored = restoreMessages(decoded.retained, key => key === hash ? image : null);
  assert.deepEqual(storeMessages(restored), decoded.retained); assert.throws(() => restoreMessages(decoded.retained, noImages));
  assert.throws(() => restoreMessages(decoded.retained, () => new TextEncoder().encode('wrong')));
});
test('native_message_phase_roundtrips_and_legacy_checkpoint_without_phase_stays_unknown', () => {
  const messages: ModelMessage[] = [{kind: 'assistant', content: [{kind: 'text', text: 'progress'}], toolCalls: [], phase: 'commentary'}];
  const stored = storeMessages(messages), array = defineSerde<readonly StoredMessage[]>({kind: 'array', item: {kind: 'ref', resolve: () => StoredMessageSerde.shape}});
  assert.equal(JSON.parse(new TextDecoder().decode(array.encode(stored)))[0].phase, 'commentary'); assert.deepEqual(restoreMessages(stored, noImages), messages);
  const legacy = array.decode(new TextEncoder().encode('[{"role":"assistant","content":[{"type":"text","text":"old"}],"tool_calls":[]}]'));
  const first = restoreMessages(legacy, noImages)[0]; assert.ok(first?.kind === 'assistant' && first.phase === null);
});
test('rejects_rules_as_history_and_incomplete_tool_pairs', () => {
  assert.throws(() => storeMessages([{kind: 'system', text: 'authoritative rules'}])); const saved = checkpoint();
  saved.retained = mutable(storeMessages([{kind: 'assistant', phase: null, content: [], toolCalls: [{namespace: null, rawArgumentsJson: null, callId: 'x', name: 'read', arguments: {}}]}]));
  failure('InvalidOutput', () => validate(saved)); saved.retained = [{role: 'tool_result', call_id: 'missing', content: 'result', is_error: false}]; failure('InvalidOutput', () => validate(saved));
});
test('remote_state_and_complete_window_remain_opaque_and_account_bound', () => {
  const saved = checkpoint(); saved.binding.kind = 'remote_window'; saved.binding.strategy_id = 'fixture.remote';
  saved.output = {kind: 'remote_window', value: [{type: 'message', role: 'user', content: 'original'}, {type: 'vendor_state', state: 'opaque'}]};
  failure('InvalidOutput', () => validate(saved)); saved.credential_scope_id = uuid(4); validate(saved); const restored = roundtrip(saved); assert.deepEqual(restored, saved);
  requireCheckpointCompatible(restored, saved.binding, saved.credential_scope_id); failure('Incompatible', () => requireCheckpointCompatible(restored, saved.binding, uuid(5)));
  const other = mutable(saved.binding); other.model.revision = 'v2'; failure('Incompatible', () => requireCheckpointCompatible(restored, other, saved.credential_scope_id));
});
test('invalid_schema_identity_and_storage_budget_never_truncate_the_window', () => {
  const saved = checkpoint(); failure('OutputBudget', () => validate(saved, 1n)); saved.schema_version = 2; failure('InvalidOutput', () => validate(saved));
  saved.schema_version = 1; saved.previous_window_id = saved.window_id; failure('InvalidOutput', () => validate(saved));
});
test('zero_watermark_only_represents_a_first_manual_window_without_retained_history', () => {
  const saved = checkpoint(); saved.source_watermark = 0n; saved.phase = 'manual'; validate(saved);
  for (const phase of ['pre_turn', 'mid_turn'] as const) {saved.phase = phase; failure('InvalidOutput', () => validate(saved));}
  saved.phase = 'manual'; saved.previous_window_id = uuid(90); failure('InvalidOutput', () => validate(saved));
  saved.previous_window_id = null; saved.retained = mutable(storeMessages([user('not empty history')])); failure('InvalidOutput', () => validate(saved));
});
test('canonical_context_roundtrips_before_last_real_user_without_becoming_retained_input', () => {
  const restored = roundtrip(midTurn()), window = restoreTextWindow(restored, noImages);
  const texts = window.map(message => {assert.ok(message.kind === 'user'); const part = message.content[0]; assert.ok(part?.kind === 'text'); return part.text;});
  assert.deepEqual(texts, ['earlier user', 'frozen project rules and exact loaded skill body', 'last real user', 'progress; evidence:paper/1/page/3']);
  assert.equal(restored.retained.length, 2); const noUsers = midTurn(); noUsers.retained = []; noUsers.canonical_context!.before_retained = 0n;
  assert.equal(restoreTextWindow(noUsers, noImages).length, 2);
});
test('opaque_mid_turn_restores_canonical_before_last_user_without_plaintext_state', () => {
  const saved = midTurn(); saved.binding.kind = 'remote_opaque'; saved.binding.strategy_id = 'fixture.v2'; saved.credential_scope_id = uuid(4);
  saved.output = {kind: 'remote_opaque', value: {type: 'compaction', encrypted_content: 'opaque state', unknown_field: 42n}}; validate(saved);
  const restored = roundtrip(saved); assert.deepEqual(storeMessages(restoreOpaqueMessages(restored, noImages)),
    [saved.retained[0], saved.canonical_context!.messages[0], saved.retained[1]]); assert.deepEqual(restored.output, saved.output);
  assert.throws(() => restoreTextWindow(restored, noImages)); requireCheckpointCompatible(restored, saved.binding, uuid(4));
  assert.throws(() => requireCheckpointCompatible(restored, saved.binding, uuid(5))); saved.canonical_context!.before_retained = 0n;
  failure('InvalidOutput', () => restoreOpaqueMessages(saved, noImages)); assert.throws(() => restoreOpaqueMessages(checkpoint(), noImages));
});
test('canonical_context_rejects_wrong_placement_scope_and_tool_or_system_impersonation', () => {
  for (let change = 0; change < 5; change++) {
    const saved = midTurn(); if (change === 0) saved.schema_version = 1; else if (change === 1) saved.phase = 'pre_turn';
    else if (change === 2) saved.canonical_context!.before_retained = 0n;
    else if (change === 3) saved.canonical_context!.messages = [{role: 'tool_result', call_id: 'unauthorized', content: 'tool result', is_error: false}];
    else saved.binding.kind = 'remote_window'; assert.throws(() => restoreTextWindow(saved, noImages));
  }
});
test('full_provider_window_restores_canonical_tail_without_projecting_protocol_objects', () => {
  const saved = midTurn(); saved.credential_scope_id = uuid(4); saved.binding.kind = 'remote_window'; saved.output = {kind: 'remote_window', value: [{type: 'future_item', opaque: 'retained'}]};
  saved.retained = []; saved.canonical_context!.before_retained = 0n;
  assert.deepEqual(restoreProviderWindowTail(saved, noImages), restoreMessages(saved.canonical_context!.messages, noImages));
  saved.retained.push(...mutable(storeMessages([user('duplicate history')]))); assert.throws(() => restoreProviderWindowTail(saved, noImages));
});
test('legacy_window_has_no_canonical_field_and_restores_without_schema_upgrade', () => {
  const legacy = checkpoint(); assert.ok(!new TextDecoder().decode(ContextCheckpointSerde.encode(legacy)).includes('canonical_context'));
  const saved = roundtrip(legacy); assert.equal(saved.schema_version, 1); assert.equal(restoreTextWindow(saved, noImages).length, 1);
});
test('empty_provider_window_roundtrips_without_losing_canonical_tail_or_credentials', () => {
  const saved = midTurn(); saved.credential_scope_id = uuid(4); saved.binding.kind = 'remote_window'; saved.output = {kind: 'remote_window', value: []};
  saved.retained = []; saved.canonical_context!.before_retained = 0n; validate(saved); const decoded = roundtrip(saved); assert.deepEqual(decoded, saved);
  assert.ok(restoreProviderWindowTail(decoded, noImages).length !== 0); saved.credential_scope_id = null; failure('InvalidOutput', () => validate(saved));
});
test('reset_checkpoint_restores_canonical_only_in_every_phase', () => {
  for (const phase of ['manual', 'pre_turn', 'mid_turn'] as const) {
    const saved = checkpoint(); saved.schema_version = 2; saved.binding.kind = 'reset_window'; saved.output = {kind: 'reset_window'}; saved.phase = phase;
    saved.canonical_context = {before_retained: 0n, messages: mutable(storeMessages([user('current authoritative context')]))}; validate(saved);
    const restored = roundtrip(saved); assert.deepEqual(restoreResetWindow(restored, noImages), [user('current authoritative context')]);
    assert.throws(() => restoreTextWindow(restored, noImages)); assert.throws(() => restoreOpaqueMessages(restored, noImages)); assert.throws(() => restoreProviderWindowTail(restored, noImages));
    saved.canonical_context.messages = []; assert.deepEqual(restoreResetWindow(saved, noImages), []);
  }
});
test('reset_rejects_legacy_missing_context_old_history_and_credential_state', () => {
  const saved = checkpoint(); saved.schema_version = 2; saved.binding.kind = 'reset_window'; saved.output = {kind: 'reset_window'}; saved.canonical_context = {before_retained: 0n, messages: []};
  for (let invalid = 0; invalid < 6; invalid++) {
    const corrupt = mutable(saved); if (invalid === 0) corrupt.schema_version = 1; else if (invalid === 1) corrupt.canonical_context = null;
    else if (invalid === 2) corrupt.retained.push(...mutable(storeMessages([user('old history')]))); else if (invalid === 3) corrupt.credential_scope_id = uuid(8);
    else if (invalid === 4) corrupt.canonical_context!.before_retained = 1n;
    else corrupt.canonical_context!.messages.push({role: 'tool_result', call_id: 'old-call', content: 'result', is_error: false});
    assert.throws(() => validate(corrupt));
  }
  assert.throws(() => validate(saved, 1n));
});
test('developer_context_roundtrips_only_in_schema_three_canonical_context', () => {
  const saved = checkpoint(); saved.schema_version = 3; saved.binding.kind = 'reset_window'; saved.output = {kind: 'reset_window'};
  const messages: ModelMessage[] = [{kind: 'developer', text: '<context_window_guidance>\ntrusted\n</context_window_guidance>'}, user('frozen resource context')];
  saved.canonical_context = {before_retained: 0n, messages: mutable(storeMessages(messages))}; validate(saved);
  const encoded = ContextCheckpointSerde.encode(saved); assert.equal(JSON.parse(new TextDecoder().decode(encoded)).canonical_context.messages[0].role, 'developer');
  const restored = roundtrip(saved); assert.deepEqual(restoreResetWindow(restored, noImages), messages);
  const oldSchema = mutable(restored); oldSchema.schema_version = 2; failure('InvalidOutput', () => validate(oldSchema));
  const empty = mutable(restored); empty.canonical_context!.messages[0] = {role: 'developer', text: ''}; failure('InvalidOutput', () => validate(empty));
  const historical = checkpoint(); historical.retained = mutable(storeMessages(messages.slice(0, 1)));
  for (const version of [1, 2, 3]) {historical.schema_version = version; assert.throws(() => validate(historical));}
});
test('schema_four_marks_only_mid_turn_provider_windows_and_survives_roundtrip', () => {
  const saved = checkpoint(); saved.schema_version = 4; saved.phase = 'mid_turn'; saved.binding.kind = 'remote_window'; saved.credential_scope_id = uuid(9);
  saved.output = {kind: 'remote_window', value: [{type: 'compaction', encrypted_content: 'synthetic'}]};
  saved.canonical_context = {before_retained: 0n, messages: [{role: 'developer', text: 'current rules'}]}; validate(saved, 16384n);
  const restored = roundtrip(saved); assert.equal(restored.schema_version, 4); assert.deepEqual(restoreProviderWindowTail(restored, noImages), [{kind: 'developer', text: 'current rules'}]);
  for (const phase of ['manual', 'pre_turn'] as const) {const invalid = mutable(restored); invalid.phase = phase; assert.throws(() => validate(invalid, 16384n));}
  saved.schema_version = 3; validate(saved, 16384n);
});
