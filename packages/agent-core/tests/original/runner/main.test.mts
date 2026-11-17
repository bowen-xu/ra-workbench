// Original tests/runner.rs six assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {reconstructHistory, validateModelRequest} from '@research-assistant/agent-core/model';
import {setup, runner, Tools, uuid, limits, begin, call, toolResponse, answer, errorCode} from './fixture.mts';
test('model_tool_model_continuation_persists_intent_and_supplies_matching_history', async () => {
  const f = setup([toolResponse(), answer()]), tools = new Tools(f.sink), result = await runner(f, tools).run(uuid(2), f.request);
  assert.equal(result.responses.length, 2); assert.equal(tools.executed, 1n); assert.notEqual(f.transport.requests[0]?.requestId, f.transport.requests[1]?.requestId);
  const feedback = f.transport.requests[1]?.messages[2]; assert.equal(feedback?.kind, 'toolResult'); if (feedback?.kind === 'toolResult') {assert.equal(feedback.callId, 'call-1'); assert.equal(feedback.content, 'source text');}
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'completed'); assert.equal(f.transport.drops, 2n); assert.equal(turn?.attemptOrder.length, 2);
  if (turn === undefined) throw new Error('turn');
  const assistant = turn.itemOrder.map(id => turn.items.get(id)).filter(item => item?.kind.type === 'assistantMessage');
  assert.equal(assistant.length, 1); assert.ok(assistant.every(item => item?.phase === 'finalAnswer')); assert.ok(!assistant.some(item => item?.phase === 'commentary'));
  for (const attempt of turn.attempts.values()) {assert.equal(attempt.requestedModel.modelId, 'test'); assert.equal(attempt.actualModel?.modelId, 'actual-test'); assert.equal(attempt.outcome, 'completed');}
  assert.ok([...turn.items.values()].some(item => item.kind.type === 'toolCall' && item.kind.providerCallId === 'call-1'));
  assert.ok([...turn.items.values()].some(item => item.kind.type === 'toolResult' && item.kind.isError === false));
  const replay = reconstructHistory(f.sink.projection), second = replay[1]; assert.equal(second?.kind, 'toolResult'); if (second?.kind === 'toolResult') {assert.equal(second.content, 'source text'); assert.equal(second.isError, false);}
  const first = f.transport.requests[0]; if (first === undefined) throw new Error('request'); validateModelRequest({...first, messages: replay}, f.transport.capabilities());
});
test('rejected_later_tool_preserves_already_accepted_first_effect_and_result', async () => {
  const f = setup([[begin(), ...call('a', '{}'), ...call('b', '{"deny":true}'), {kind: 'completed', reason: 'toolCalls', endTurn: null}]]), tools = new Tools(f.sink);
  await assert.rejects(runner(f, tools).run(uuid(2), f.request), errorCode('ToolRejectionDiagnostic')); assert.equal(tools.executed, 1n);
  assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.completed));
});
test('exhausted_model_budget_does_not_start_tools_that_cannot_continue', async () => {
  const f = setup([toolResponse()]), tools = new Tools(f.sink); await assert.rejects(runner(f, tools, {...limits(), model_calls: 1n}).run(uuid(2), f.request), errorCode('Budget')); assert.equal(tools.executed, 0n);
});
test('incomplete_stream_keeps_partial_text_and_never_executes_tools', async () => {
  const f = setup([[begin(), {kind: 'textDelta', text: 'partial'}]]), tools = new Tools(f.sink); await assert.rejects(runner(f, tools).run(uuid(2), f.request));
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'failed'); assert.ok([...turn?.items.values() ?? []].some(item => item.text === 'partial' && item.interrupted)); assert.equal(tools.executed, 0n);
});
test('sink_failure_prevents_model_work', async () => {
  const f = setup([answer()]); f.sink.fail = true; const tools = new Tools(f.sink); await assert.rejects(runner(f, tools).run(uuid(2), f.request), errorCode('EventSink')); assert.deepEqual(f.transport.requests, []);
});
test('dropping_run_releases_a_pending_model_stream', {timeout: 1000}, async () => {
  const f = setup([[]]); f.transport.pending = true; const tools = new Tools(f.sink), controller = new AbortController();
  const operation = runner(f, tools).run(uuid(2), f.request, controller.signal); await f.transport.reading.promise; controller.abort(); await assert.rejects(operation);
  assert.equal(f.transport.drops, 1n); assert.equal(tools.executed, 0n);
});
