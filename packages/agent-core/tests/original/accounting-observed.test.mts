// Original accounting/observed/tests.rs assertions, c54f796; not executed during source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ContextAccounting, ServerObservedEstimator, Utf8JsonTokenEstimator} from '../../src/context/accounting.mts';
import {ModelError} from '../../src/model/types.mts';
import type {ModelMessage, ModelRequest, ModelResponse} from '../../src/model/types.mts';
import {text, usage, window as baseWindow} from './accounting-fixture.mts';
import {uuid} from './projection-fixture.mts';
const estimator = (): ServerObservedEstimator => new ServerObservedEstimator(new Utf8JsonTokenEstimator());
const window = (): ReturnType<typeof baseWindow> => {const value = baseWindow(); return {...value, binding: {...value.binding, model: {...value.binding.model, modelId: 'fixture'}}};};
test('latest_response_usage_plus_local_tail_replaces_instead_of_accumulating', () => {
  const e = estimator(), messages = [text('already observed')]; e.observe(messages, [], usage(900n, 100n), null); assert.equal(e.estimateWindow(messages, [], null), 1000n);
  const tail: ModelMessage = {kind: 'toolResult', callId: 'tool1', content: 'evidence', isError: false}, delta = new Utf8JsonTokenEstimator().estimate([tail], []);
  assert.notEqual(delta, null); messages.push(tail); assert.equal(e.estimateWindow(messages, [], null), 1000n + delta!);
  e.observe(messages, [], usage(1300n, 50n), null); assert.equal(e.estimateWindow(messages, [], null), 1350n);
});
test('window_prefix_and_tool_changes_invalidate_the_observation', () => {
  const e = estimator(), messages = [text('same prefix')], checkpoint = window(); e.observe(messages, [], usage(900n, 100n), checkpoint);
  assert.equal(e.estimateWindow(messages, [], checkpoint), 1000n);
  assert.equal(e.estimateWindow(messages, [], {...checkpoint, window_id: uuid(4)}), new Utf8JsonTokenEstimator().estimate(messages, []));
  assert.equal(e.estimateWindow([text('changed authority')], [], checkpoint), new Utf8JsonTokenEstimator().estimate([text('changed authority')], []));
  const tools = [{namespace: null, name: 'read', description: 'changed schema', parameters: {}}];
  assert.equal(e.estimateWindow(messages, tools, checkpoint), new Utf8JsonTokenEstimator().estimate(messages, tools));
});
test('missing_complete_usage_clears_baseline_and_unknown_tail_is_not_zero', () => {
  const e = estimator(), messages = [text('observed')]; e.observe(messages, [], usage(900n, 100n), null);
  messages.push({kind: 'user', content: [{kind: 'image', mediaType: 'image/png', bytes: new Uint8Array([1])}], sourceItemId: null});
  assert.equal(e.estimateWindow(messages, [], null), null); messages.pop(); e.observe(messages, [], usage(500n, null), null);
  assert.equal(e.estimateWindow(messages, [], null), new Utf8JsonTokenEstimator().estimate(messages, []));
});
test('observed_and_tail_overflow_are_explicit_errors', () => {
  const e = estimator(), max = (1n << 64n) - 1n;
  assert.throws(() => e.observe([], [], usage(max, 1n), null), error => error instanceof ModelError && error.code === 'BudgetExceeded');
  e.observe([], [], usage(max, 0n), null); assert.throws(() => e.estimateWindow([text('tail')], [], null), error => error instanceof ModelError && error.code === 'BudgetExceeded');
});
test('different_actual_model_cannot_establish_or_reuse_the_exact_model_baseline', () => {
  const model = window().binding.model, accounting = new ContextAccounting({unknown_window_trigger_tokens: null, model, budget: null, estimator: estimator()});
  const request: ModelRequest = {capturedHistory: null, requestId: uuid(5), model, messages: [text('completed prefix')], tools: [], maxOutputTokens: 128, parallelToolCalls: false, reasoningEffort: null};
  const response: ModelResponse = {responseId: 'response1', actualModel: model, actualModelObserved: true, text: 'done', output: [], endTurn: null, toolCalls: [], usage: usage(900n, 100n)};
  accounting.observeResponse(request, response, null); assert.equal(accounting.estimate(model, request.messages, []), 1000n);
  accounting.observeResponse(request, {...response, actualModel: {...model, revision: 'other revision'}}, null);
  assert.equal(accounting.estimate(model, request.messages, []), new Utf8JsonTokenEstimator().estimate(request.messages, []));
});
