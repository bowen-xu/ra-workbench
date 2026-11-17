// Original subtasks.rs inline assertions at Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {MAX_DEPTH, MAX_PROMPT_BYTES, SpawnRequest, SubtaskError, validateChild, type SubtaskSpec} from '@research-assistant/agent-core/subtasks';
const uuid = (value: number): string => `00000000-0000-0000-0000-${value.toString(16).padStart(12, '0')}`;
const spec = (depth: number): SubtaskSpec => ({parent_conversation_id: uuid(1), child_conversation_id: uuid(3),
  parent_context_snapshot_id: uuid(2), child_context_snapshot_id: uuid(2), depth, model_calls: 4n, tool_calls: 8n, approved_servers: new Set(['literature'])});
const code = (expected: SubtaskError['code']) => (error: unknown): boolean => error instanceof SubtaskError && error.code === expected;
test('child_can_narrow_but_not_expand_scope', () => {
  const parent = spec(0), child: SubtaskSpec = {parent_conversation_id: parent.child_conversation_id, child_conversation_id: uuid(4),
    parent_context_snapshot_id: parent.child_context_snapshot_id, child_context_snapshot_id: parent.child_context_snapshot_id,
    depth: 1, model_calls: 2n, tool_calls: 3n, approved_servers: new Set()};
  validateChild(parent, child);
  assert.throws(() => validateChild(parent, {...child, approved_servers: new Set(['shell'])}), code('PermissionExpanded'));
  assert.throws(() => validateChild(parent, {...child, approved_servers: new Set(), tool_calls: 9n}), code('BudgetExpanded'));
});
test('depth_and_identity_are_bounded', () => {
  const parent = spec(MAX_DEPTH), child: SubtaskSpec = {...spec(MAX_DEPTH + 1), parent_conversation_id: parent.child_conversation_id,
    child_conversation_id: uuid(5), parent_context_snapshot_id: parent.child_context_snapshot_id, child_context_snapshot_id: parent.child_context_snapshot_id, depth: MAX_DEPTH + 1};
  assert.throws(() => validateChild(parent, child), code('DepthExceeded'));
});
test('spawn_request_is_bounded_before_host_execution', () => {
  const valid = new SpawnRequest({prompt: 'delegate this paragraph', context_snapshot_id: uuid(9), model_calls: 2n, tool_calls: 3n, approved_servers: new Set(['literature'])});
  valid.validate();
  assert.throws(() => new SpawnRequest({...valid.clone(), prompt: ' '}).validate(), code('InvalidRequest'));
  assert.throws(() => new SpawnRequest({...valid.clone(), prompt: 'x'.repeat(MAX_PROMPT_BYTES + 1)}).validate(), code('InvalidRequest'));
});
