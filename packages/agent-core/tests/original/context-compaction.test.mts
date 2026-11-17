// Original context/compaction.rs inline assertions, c54f796; not executed during source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compactHistory, compactIfNeeded, hashHistory, truncateTextToBytes} from '../../src/context/compaction.mts';
import type {ContentPart, ModelMessage} from '../../src/model/types.mts';
import {utf8Length} from '../../src/primitives.mts';
const text = (value: string): ContentPart[] => [{kind: 'text', text: value}];
const user = (value: string): ModelMessage => ({kind: 'user', content: text(value), sourceItemId: null});
const assistant = (value: string): ModelMessage => ({kind: 'assistant', phase: null, content: text(value), toolCalls: []});
test('preserves_developer_prefix_and_hashes_its_role_independently', () => {
  const history: ModelMessage[] = [{kind: 'system', text: 'rules'}, {kind: 'developer', text: 'guidance'}, user('old'.repeat(100)), user('latest')];
  const compacted = compactHistory(history, 40n, 1024n); assert.deepEqual(compacted.messages.slice(0, 2), history.slice(0, 2)); assert.equal(compacted.messages.length, 3);
  assert.notEqual(hashHistory([{kind: 'developer', text: 'same'}]), hashHistory([{kind: 'system', text: 'same'}]));
});
test('preserves_system_and_newest_complete_user_led_suffix', () => {
  const history: ModelMessage[] = [{kind: 'system', text: 'rules'}, user('old question'), assistant('old answer'), user('new question'), assistant('new answer')];
  const compacted = compactHistory(history, 30n, 1024n); assert.equal(compacted.messages.length, 3); assert.equal(compacted.messages[0]?.kind, 'system'); assert.equal(compacted.messages[1]?.kind, 'user');
  assert.equal(compacted.record.omitted_message_count, 2n); assert.ok(compacted.record.summary_input.includes('old question')); assert.ok(compacted.record.summary_input.includes('old answer'));
});
test('never_starts_retained_history_with_a_tool_result', () => {
  const history: ModelMessage[] = [user('old'), {kind: 'assistant', phase: null, content: [], toolCalls: [{namespace: null, rawArgumentsJson: null, callId: 'c1', name: 'read', arguments: {path: 'a'}}]},
    {kind: 'toolResult', callId: 'c1', content: 'result', isError: false}, user('latest'), assistant('answer')];
  const compacted = compactHistory(history, 20n, 1024n); assert.equal(compacted.messages[0]?.kind, 'user'); assert.equal(compacted.messages[1]?.kind, 'assistant');
});
test('records_content_sensitive_hash_without_mutating_original', () => {
  const first = [user('abc')], second = [user('xyz')], a = compactHistory(first, 100n, 100n), b = compactHistory(second, 100n, 100n);
  assert.notEqual(a.record.history_sha256, b.record.history_sha256); assert.equal(a.record.omitted_message_count, 0n); assert.equal(a.record.summary_input, '');
});
test('truncates_summary_on_utf8_boundary', () => {
  const compacted = compactHistory([user('旧问题一二三'), assistant('旧回答'), user('new')], 3n, 8n); assert.ok(utf8Length(compacted.record.summary_input) <= 8n);
  assert.equal(truncateTextToBytes('一二三', 7n), '一二');
});
test('automatic_policy_only_projects_after_trigger', () => {
  const history = [user('hello')], policy = {trigger_bytes: 5n, request_max_bytes: 5n, summary_max_bytes: 32n};
  assert.notEqual(compactIfNeeded(history, policy), null); assert.equal(compactIfNeeded(history, {...policy, trigger_bytes: 99n}), null);
});
