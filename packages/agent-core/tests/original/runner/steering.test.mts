// Original tests/runner/steering.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {setup, runner, Tools, uuid, answer, toolResponse, errorCode} from './fixture.mts';
import {Input, user, userTexts} from './steering/fixture.mts';
test('input_at_answer_boundary_continues_same_turn_before_sealing', async () => {
  const f = setup([answer(), answer()]), tools = new Tools(f.sink), input = new Input(f.sink, [[user('clarification')]]), result = await runner(f, tools).runWithInput(uuid(2), f.request, input);
  assert.equal(result.responses.length, 2); assert.deepEqual(input.closing, [true, false, true]); assert.notEqual(f.transport.requests[0]?.requestId, f.transport.requests[1]?.requestId);
  assert.ok(!userTexts(f.transport.requests[0]?.messages ?? []).includes('clarification')); assert.deepEqual(f.transport.requests[1]?.messages.at(-1), user('clarification'));
  assert.equal(f.sink.projection.activeTurn(), null); assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'userMessage' && item.completed)); assert.equal(tools.executed, 0n);
});
test('steering_cannot_inject_assistant_history', async () => {
  const f = setup([answer()]), tools = new Tools(f.sink), input = new Input(f.sink, [[{kind: 'assistant', phase: null, content: [], toolCalls: []}]]);
  await assert.rejects(runner(f, tools).runWithInput(uuid(2), f.request, input), errorCode('EventSink')); assert.equal(f.transport.requests.length, 1);
});
test('steering_after_tools_preserves_call_result_order', async () => {
  const f = setup([toolResponse(), answer()]), tools = new Tools(f.sink), input = new Input(f.sink, [[user('use this evidence')]]); await runner(f, tools).runWithInput(uuid(2), f.request, input);
  const messages = f.transport.requests[1]?.messages; assert.deepEqual(messages?.map(message => message.kind), ['user', 'canonicalOutput', 'toolResult', 'user']);
  const call = messages?.[1], result = messages?.[2]; if (call?.kind !== 'canonicalOutput' || call.item.normalized?.type !== 'toolCall' || result?.kind !== 'toolResult') throw new Error('tool pair');
  assert.equal(call.item.normalized.callId, 'call-1'); assert.equal(result.callId, 'call-1'); assert.equal(tools.executed, 1n);
});
test('multiple_pending_steers_share_the_next_model_request_in_order', async () => {
  const f = setup([toolResponse(), answer()]), tools = new Tools(f.sink), first = uuid(501), second = uuid(502), a = user('first pending steer', first), b = user('second pending steer', second), input = new Input(f.sink, [[a], [b]]);
  await runner(f, tools).runWithInput(uuid(2), f.request, input); assert.equal(f.transport.requests.length, 2); assert.ok(!f.transport.requests[0]?.messages.some(message => message.kind === 'user' && (message.sourceItemId === first || message.sourceItemId === second)));
  const messages = f.transport.requests[1]?.messages; assert.deepEqual(messages?.map(message => message.kind), ['user', 'canonicalOutput', 'toolResult', 'user', 'user']); assert.deepEqual(messages?.[3], a); assert.deepEqual(messages?.[4], b);
});
