// Original runner/stop_message.rs inline assertions, Workbench c54f796; Apache-2.0.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {stopHookLastAssistantMessage} from '../../src/runner/stop-message.mts';
import type {ModelResponse} from '@research-assistant/agent-core/model';
function response(text: string, messages: readonly string[]): ModelResponse {
  return {responseId: 'response', actualModel: {providerId: 'test', modelId: 'test', revision: null}, actualModelObserved: false,
    text, output: messages.map((text, index) => ({type: 'message', itemId: String(index), text, phase: null})),
    toolCalls: [], usage: {inputTokens: null, outputTokens: null}, endTurn: null};
}
test('uses_last_visible_item_not_the_concatenated_response', () => {
  const value = response('not authoritative', ['first', 'second<oai-mem-citation>private</oai-mem-citation> tail', '  ']);
  assert.equal(stopHookLastAssistantMessage(value), 'second tail');
  assert.equal(stopHookLastAssistantMessage(response('not fallback', ['<oai-mem-citation>x</oai-mem-citation>'])), null);
});
test('legacy_text_preserves_whitespace_and_upstream_tag_eof_rules', () => {
  assert.equal(stopHookLastAssistantMessage(response(' before <oai-mem-citation>hidden', [])), ' before ');
  assert.equal(stopHookLastAssistantMessage(response('partial <oai-mem-', [])), 'partial <oai-mem-'); assert.equal(stopHookLastAssistantMessage(response(' \n ', [])), null);
});
