// Original token_budget/metadata.rs inline tests, c54f796; no execution claim in the source pass.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TokenBudgetContext} from '../../src/context/token-budget/metadata.mts';
import {uuid} from './projection-fixture.mts';
test('initial_window_has_no_previous_or_hint_and_uses_developer_role', () => {
  const message = new TokenBudgetContext({conversation_id: uuid(1), first_window_id: uuid(2), previous_window_id: null, window_id: uuid(2), thread_hint: null}).intoMessage();
  assert.deepEqual(message, {kind: 'developer', text: `<context_window>\nThread id: ${uuid(1)}\nFirst context window id: ${uuid(2)}\nCurrent context window id: ${uuid(2)}\n</context_window>`});
});
test('reset_window_keeps_pinned_field_order_and_verbatim_host_hint', () => {
  const message = new TokenBudgetContext({conversation_id: uuid(1), first_window_id: uuid(2), previous_window_id: uuid(3), window_id: uuid(4), thread_hint: '  durable notes\nsource anchors  '}).intoMessage();
  assert.equal(message.kind, 'developer'); assert.ok(message.kind === 'developer');
  assert.ok(message.text.includes(`Current context window id: ${uuid(4)}\nPrevious context window id: ${uuid(3)}\n  durable notes\nsource anchors  \n</context_window>`));
  const restored = TokenBudgetContext.fromBody(message.text); assert.equal(restored?.thread_hint, '  durable notes\nsource anchors  '); assert.deepEqual(restored?.intoMessage(), message);
});
test('reserved_metadata_rejects_malformed_identity_and_unrelated_text_is_untouched', () => {
  assert.equal(TokenBudgetContext.fromBody('ordinary developer guidance'), null);
  assert.throws(() => TokenBudgetContext.fromBody('<context_window>\nThread id: invalid\n</context_window>'));
  assert.throws(() => TokenBudgetContext.fromBody(`<context_window>\nThread id: ${uuid(0)}\n</context_window>`));
});
test('initial_hint_cannot_be_mistaken_for_previous_window_identity', () => {
  const hint = 'Previous context window id: notes are text, not identity';
  const message = new TokenBudgetContext({conversation_id: uuid(1), first_window_id: uuid(2), previous_window_id: null, window_id: uuid(2), thread_hint: hint}).intoMessage();
  assert.ok(message.kind === 'developer'); const decoded = TokenBudgetContext.fromBody(message.text);
  assert.equal(decoded?.previous_window_id, null); assert.equal(decoded?.thread_hint, hint);
});
