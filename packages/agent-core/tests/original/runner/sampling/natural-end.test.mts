// Original tests/runner/sampling/natural_end.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {SamplingContext, RunError, type PreparedSamplingContext} from '@research-assistant/agent-core/runner';
import {ModelError, type ModelRequest} from '@research-assistant/agent-core/model';
import {setup, runner, Tools, Sink, uuid, begin, answer, toolResponse, limits, RetryRecorder, errorCode} from '../fixture.mts';
import {Input} from '../steering/fixture.mts'; import {pending} from './fixture.mts';
class EndBoundary extends SamplingContext {
  completed = 0n; prepared = 0n; fail: ModelError | null = null;
  constructor(readonly input: Input, readonly sink: Sink) {super();}
  async prepare(_turn: string, request: ModelRequest): Promise<PreparedSamplingContext> {this.prepared++; return {request, compacted: false};}
  override async observeNaturalEnd(turn: string, request: ModelRequest): Promise<void> {
    assert.equal(this.input.closing.at(-1), true); assert.deepEqual(this.input.drains, []); assert.equal(this.sink.projection.activeTurn(), turn);
    const last = request.messages.at(-1); assert.equal(last?.kind, 'assistant'); if (last?.kind === 'assistant') assert.deepEqual(last.toolCalls, []);
    this.completed++; if (this.fail !== null) throw RunError.fromModel(this.fail);
  }
}
test('natural_end_occurs_once_after_pending_steer_and_before_terminal_commit', async () => {
  const f = setup([answer(), answer()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new EndBoundary(input, f.sink);
  const result = await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary);
  assert.equal(boundary.completed, 1n); assert.equal(boundary.prepared, 1n); assert.equal(f.transport.requests.length, 2); assert.equal(result.responses.length, 2); assert.equal(tools.executed, 0n); assert.equal(f.sink.projection.turn(uuid(2))?.outcome, 'completed');
});
test('terminal_contributor_failure_cannot_be_reported_as_success', async () => {
  for (const [code, outcome] of [['Canceled', 'canceled'], ['Unavailable', 'failed']] as const) {const f = setup([answer()]), tools = new Tools(f.sink), input = new Input(f.sink), boundary = new EndBoundary(input, f.sink); boundary.fail = new ModelError(code);
    await assert.rejects(runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary), error => error instanceof RunError && error.code === 'Model' && error.modelError?.code === code);
    assert.equal(boundary.completed, 1n); assert.equal(boundary.prepared, 0n); assert.equal(f.transport.requests.length, 1); assert.equal(f.sink.projection.turn(uuid(2))?.outcome, outcome);}
});
test('unfinished_tool_batch_does_not_reach_natural_end', async () => {
  const f = setup([toolResponse()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new EndBoundary(input, f.sink);
  await assert.rejects(runner(f, tools, {...limits(), model_calls: 1n}).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary), errorCode('Budget'));
  assert.equal(boundary.completed, 0n); assert.equal(tools.executed, 0n); assert.equal(input.drains.length, 1);
});
test('incomplete_stream_never_seals_input_or_records_terminal_context', async () => {
  const f = setup([[begin()]]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new EndBoundary(input, f.sink);
  await assert.rejects(runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary)); assert.equal(boundary.completed, 0n); assert.deepEqual(input.closing, []); assert.equal(input.drains.length, 1);
});
