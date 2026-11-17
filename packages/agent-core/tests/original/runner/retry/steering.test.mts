// Original tests/runner/retry/steering.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, type ModelMessage, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {TurnRunner, TurnInputSource, type RetryWait} from '@research-assistant/agent-core/runner';
import {setup, Tools, uuid, begin, answer, limits, NoAdditionalInputForTest, RetryRecorder} from '../fixture.mts';
import {script, response, failure, toolStep, sameInput} from './fixture.mts';
class LateInput extends TurnInputSource {
  available = false; drains = 0n;
  async hasPending(): Promise<boolean> {return this.available;} async hasPendingOrSeal(): Promise<boolean> {return this.available;}
  async drain(): Promise<ModelMessage[]> {this.drains++; const available = this.available; this.available = false; return available ? [{kind: 'user', content: [{kind: 'text', text: 'late steering'}], sourceItemId: null}] : [];}
}
class AdmitDuringBackoff implements RetryWait {constructor(readonly input: LateInput) {} async wait(): Promise<void> {this.input.available = true;}}
test('input_arriving_during_backoff_waits_until_the_retried_sample_completes', async () => {
  const f = setup([]), transport = script([toolStep(0), failure(new ModelError('ServerOverloaded'), true), response(answer()), response(answer())]), tools = new Tools(f.sink), input = new LateInput();
  await new TurnRunner({...f, transport, tools, limits: {...limits(), model_calls: 4n}}).runWithRetryWait(uuid(2), f.request, input, new AdmitDuringBackoff(input));
  assert.equal(transport.requests.length, 4); sameInput(transport.requests[1], transport.requests[2]);
  assert.equal(transport.requests[2]?.messages.filter(message => message.kind === 'user').length, 1); assert.equal(transport.requests[3]?.messages.filter(message => message.kind === 'user').length, 2); assert.equal(input.drains, 2n); assert.equal(tools.executed, 1n);
});
test('incomplete_unexecuted_tool_arguments_are_discarded_before_safe_stream_retry', async () => {
  const f = setup([]), output: (ModelStreamEvent | ModelError)[] = [begin(), {kind: 'textDelta', text: ''}, {kind: 'toolCallStarted', callId: 'partial-tool', name: 'read'},
    {kind: 'toolArgumentsDelta', callId: 'partial-tool', delta: '{"partial'}, new ModelError('ServerOverloaded')];
  const transport = script([{kind: 'stream', events: output}, response(answer())]), tools = new Tools(f.sink), waits: bigint[] = [];
  await new TurnRunner({...f, transport, tools, limits: limits()}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits));
  assert.equal(tools.executed, 0n); assert.deepEqual(waits, [250n]); sameInput(transport.requests[0], transport.requests[1]);
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.items.size, 1); assert.equal(turn?.items.values().next().value?.text, 'answer');
});
