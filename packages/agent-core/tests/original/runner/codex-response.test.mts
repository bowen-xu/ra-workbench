// Original tests/runner/codex_response.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {reconstructHistory, validateModelRequest, ModelError, type ModelMessage, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import type {AssistantMessagePhase} from '@research-assistant/agent-core/protocol';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {setup, runner, Tools, uuid, begin, call, toolResponse, answer} from './fixture.mts';
function canonicalMessage(message: ModelMessage | undefined) {if (message?.kind !== 'canonicalOutput') throw new Error('canonical output expected'); if (message.item.normalized?.type !== 'message') throw new Error('assistant item expected'); return message.item.normalized;}
function canonicalCall(message: ModelMessage | undefined) {if (message?.kind !== 'canonicalOutput') throw new Error('canonical output expected'); if (message.item.normalized?.type !== 'toolCall') throw new Error('call item expected'); return message.item.normalized;}
function message(id: string, text: string, phase: AssistantMessagePhase | null): ModelStreamEvent[] {return [{kind: 'assistantMessageStarted', itemId: id, phase}, {kind: 'assistantTextDelta', itemId: id, text}, {kind: 'assistantMessageCompleted', itemId: id, phase}];}
function nativeAnswer(id: string, text: string, phase: AssistantMessagePhase | null, endTurn: boolean | null): ModelStreamEvent[] {return [begin(), ...message(id, text, phase), {kind: 'outputOrder', items: [{kind: 'message', id}]}, {kind: 'completed', reason: 'stop', endTurn}];}
test('explicit_end_turn_false_continues_without_tools_and_retains_native_phase', async () => {
  const f = setup([nativeAnswer('progress', 'checking', 'commentary', false), nativeAnswer('answer', 'finished', 'finalAnswer', true)]), tools = new Tools(f.sink);
  await runner(f, tools).run(uuid(2), f.request); assert.equal(f.transport.requests.length, 2); assert.equal(canonicalMessage(f.transport.requests[1]?.messages[1]).phase, 'commentary');
  const history = reconstructHistory(f.sink.projection); assert.equal(canonicalMessage(history[0]).phase, 'commentary'); assert.equal(canonicalMessage(history[1]).phase, 'finalAnswer'); assert.equal(tools.executed, 0n);
});
test('commentary_and_unknown_phase_do_not_force_another_request', async () => {
  for (const phase of ['commentary', null] as const) {const f = setup([nativeAnswer('message', 'stopped', phase, null)]), tools = new Tools(f.sink); await runner(f, tools).run(uuid(2), f.request);
    assert.equal(f.transport.requests.length, 1); const turn = f.sink.projection.turn(uuid(2)), id = turn?.itemOrder[0], item = id === undefined ? undefined : turn?.items.get(id);
    assert.equal(item?.phase, phase); assert.equal(item?.nativePhase, phase);}
});
test('accepted_item_order_survives_tools_history_and_explicit_end_turn_true', async () => {
  const output: ModelStreamEvent[] = [begin(), ...message('first', 'before call', 'commentary'), ...call('call-1', '{}'), ...message('second', 'after call', 'commentary'),
    {kind: 'outputOrder', items: [{kind: 'message', id: 'first'}, {kind: 'toolCall', id: 'call-1'}, {kind: 'message', id: 'second'}]}, {kind: 'completed', reason: 'toolCalls', endTurn: true}];
  const f = setup([output, answer()]), tools = new Tools(f.sink); await runner(f, tools).run(uuid(2), f.request);
  assert.equal(f.transport.requests.length, 2, 'end_turn=true does not discard tools'); assert.equal(canonicalMessage(f.transport.requests[1]?.messages[1]).text, 'before call');
  assert.equal(canonicalCall(f.transport.requests[1]?.messages[2]).callId, 'call-1'); assert.equal(canonicalMessage(f.transport.requests[1]?.messages[3]).text, 'after call');
  const turn = f.sink.projection.turn(uuid(2)), items = turn?.itemOrder.map(id => turn.items.get(id)); assert.equal(items?.[0]?.text, 'before call'); assert.equal(items?.[1]?.kind.type, 'toolCall'); assert.equal(items?.[2]?.text, 'after call'); assert.equal(items?.[3]?.kind.type, 'toolResult');
  const replay = reconstructHistory(f.sink.projection); validateModelRequest({...f.request, messages: replay}, f.transport.capabilities()); assert.equal(canonicalMessage(replay[2]).text, 'after call'); assert.equal(canonicalMessage(replay[2]).phase, 'commentary');
});
test('failed_response_keeps_done_native_messages_but_interrupts_unfinished_drafts', async () => {
  const broken: ModelStreamEvent[] = [begin(), ...message('done-part', 'failed complete item', 'commentary'), {kind: 'assistantMessageStarted', itemId: 'draft', phase: null}, {kind: 'assistantTextDelta', itemId: 'draft', text: 'failed draft'}];
  const f = setup([broken, nativeAnswer('answer', 'recovered', null, null)]), tools = new Tools(f.sink); await runner(f, tools).run(uuid(2), f.request);
  assert.equal(f.transport.requests[1]?.messages.length, (f.transport.requests[0]?.messages.length ?? 0) + 1); assert.equal(canonicalMessage(f.transport.requests[1]?.messages.at(-1)).text, 'failed complete item');
  for (const item of f.sink.projection.turn(uuid(2))?.items.values() ?? []) if (item.text.startsWith('failed')) {assert.equal(item.completed, item.text === 'failed complete item'); assert.equal(item.interrupted, item.text === 'failed draft');}
  const history = reconstructHistory(f.sink.projection); assert.equal(history.length, 2); assert.equal(canonicalMessage(history[1]).text, 'recovered'); assert.equal(canonicalMessage(history[1]).phase, null);
});
test('text_between_two_calls_keeps_native_order_and_both_result_pairs', async () => {
  const output: ModelStreamEvent[] = [begin(), ...call('first-call', '{}'), ...message('progress', 'between calls', 'commentary'), ...call('second-call', '{}'),
    {kind: 'outputOrder', items: [{kind: 'toolCall', id: 'first-call'}, {kind: 'message', id: 'progress'}, {kind: 'toolCall', id: 'second-call'}]}, {kind: 'completed', reason: 'toolCalls', endTurn: null}];
  const f = setup([output, answer()]), tools = new Tools(f.sink); await runner(f, tools).run(uuid(2), f.request); assert.equal(tools.executed, 2n);
  validateModelRequest({...f.request, messages: reconstructHistory(f.sink.projection)}, f.transport.capabilities());
  const turn = f.sink.projection.turn(uuid(2)), items = turn?.itemOrder.map(id => turn.items.get(id));
  assert.equal(items?.[0]?.kind.type, 'toolCall'); if (items?.[0]?.kind.type === 'toolCall') assert.equal(items[0].kind.providerCallId, 'first-call');
  assert.equal(items?.[1]?.text, 'between calls'); assert.equal(items?.[2]?.kind.type, 'toolCall'); if (items?.[2]?.kind.type === 'toolCall') assert.equal(items[2].kind.providerCallId, 'second-call');
  assert.equal(items?.[3]?.kind.type, 'toolResult'); assert.equal(items?.[4]?.kind.type, 'toolResult');
  const source = f.transport.requests[1]; if (source === undefined) throw new Error('request'); const messages = [...source.messages]; messages.splice(3, 0, {kind: 'user', content: [{kind: 'text', text: 'cannot overtake pending tools'}], sourceItemId: null});
  assert.throws(() => validateModelRequest({...source, messages}, f.transport.capabilities()), error => error instanceof ModelError && error.code === 'InvalidRequest');
});
function flatten(messages: readonly ModelMessage[]): string[] {
  const result: string[] = [], aliases = new Map<string, number>();
  for (const message of messages) {
    if (message.kind === 'canonicalOutput') {
      assert.equal(message.item.native, null, 'legacy Chat has no invented native envelope'); const item = message.item.normalized;
      if (item === null) throw new Error('legacy normalized output');
      if (item.type === 'reasoningSummary') throw new Error('legacy fixture has no reasoning summary');
      if (item.type === 'message') {assert.equal(item.phase, null, 'legacy display phase must not become provider phase'); if (item.text !== '') result.push(`text:${item.text}`);}
      else {const index = aliases.size; aliases.set(item.callId, index); result.push(`call:${index}:${item.name}:${item.rawArgumentsJson}`);}
    } else if (message.kind === 'assistant') {
      assert.equal(message.phase, null, 'legacy display phase must not become provider phase'); for (const part of message.content) if (part.kind === 'text') result.push(`text:${part.text}`);
      for (const call of message.toolCalls) {const index = aliases.size; aliases.set(call.callId, index); result.push(`call:${index}:${call.name}:${new TextDecoder().decode(encodeCanonicalJsonValue(call.arguments))}`);}
    } else if (message.kind === 'toolResult') result.push(`result:${aliases.get(message.callId)}:${message.content}`);
  }
  return result;
}
test('legacy_chat_text_before_tools_keeps_replay_equivalent_to_live_request', async () => {
  const output = toolResponse(); output.splice(1, 0, {kind: 'textDelta', text: 'before legacy call'}); const f = setup([output, answer()]), tools = new Tools(f.sink);
  const result = await runner(f, tools).run(uuid(2), f.request), turn = f.sink.projection.turn(uuid(2)), first = turn?.itemOrder[0], second = turn?.itemOrder[1];
  assert.equal(first === undefined ? undefined : turn?.items.get(first)?.text, 'before legacy call'); assert.equal(second === undefined ? undefined : turn?.items.get(second)?.kind.type, 'toolCall');
  assert.deepEqual(flatten(reconstructHistory(f.sink.projection)), flatten(result.messages));
});
