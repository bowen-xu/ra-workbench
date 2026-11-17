// Original tests/runner/retry.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, reconstructHistory, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {TurnRunner, RunError, type RetryWait} from '@research-assistant/agent-core/runner';
import {setup, runner, Tools, uuid, begin, call, answer, limits, NoAdditionalInputForTest, RetryRecorder} from './fixture.mts';
import {script, response, failure, toolStep, sameInput} from './retry/fixture.mts';
import {ownedWait} from '../compaction-hooks-fixture.mts';
const modelError = (expected: ModelError['code']) => (error: unknown): boolean => error instanceof RunError && error.code === 'Model' && error.modelError?.code === expected;
test('transient_model_failure_uses_host_backoff_before_retrying', async () => {
  const f = setup([answer()]); f.transport.failures = 1n; const tools = new Tools(f.sink), delays: bigint[] = [];
  const result = await runner(f, tools).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(delays));
  assert.equal(result.responses.length, 1); assert.deepEqual(delays, [250n]); assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].every(item => item.kind.type !== 'assistantMessage' || item.text !== ''));
});
test('incomplete_stream_without_output_can_retry_without_replaying_text', async () => {
  const f = setup([[], answer()]), tools = new Tools(f.sink), delays: bigint[] = [];
  const result = await runner(f, tools).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(delays)); assert.equal(result.responses.length, 1); assert.deepEqual(delays, [250n]);
});
test('overload_after_six_tools_retries_only_generation_with_identical_saved_results', async () => {
  for (const inStream of [false, true]) {
    const f = setup([]), transport = script([...Array.from({length: 6}, (_, index) => toolStep(index)), failure(new ModelError('ServerOverloaded'), inStream), failure(new ModelError('ServerOverloaded'), inStream), response(answer())]), tools = new Tools(f.sink), waits: bigint[] = [];
    const run = new TurnRunner({...f, transport, tools, limits: {...limits(), model_calls: 9n, tool_calls: 6n}});
    const result = await run.runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits));
    assert.equal(result.responses.length, 7); assert.equal(tools.executed, 6n); assert.deepEqual(waits, [250n, 500n]); assert.equal(transport.requests.length, 9);
    sameInput(transport.requests[6], transport.requests[7]); sameInput(transport.requests[7], transport.requests[8]);
    assert.equal(transport.requests[8]?.messages.filter(message => message.kind === 'toolResult').length, 6); assert.equal(transport.requests[8]?.messages.filter(message => message.kind === 'user').length, 1);
    const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'completed'); assert.equal([...turn?.attempts.values() ?? []].filter(attempt => attempt.outcome === 'failed').length, 2);
    const history = reconstructHistory(f.sink.projection); assert.equal(history.filter(message => message.kind === 'toolResult').length, 6); assert.equal(history.some(message => message.kind === 'user'), false);
  }
});
test('successful_sampling_resets_the_next_requests_retry_allowance', async () => {
  const f = setup([]), transport = script([failure(new ModelError('Unavailable'), false), failure(new ModelError('ServerOverloaded'), true), toolStep(0), failure(new ModelError('InternalServerError'), true), failure(new ModelError('RateLimited'), true), response(answer())]), tools = new Tools(f.sink), waits: bigint[] = [];
  await new TurnRunner({...f, transport, tools, limits: {...limits(), model_calls: 6n}}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits));
  assert.deepEqual(waits, [250n, 500n, 250n, 500n]); assert.equal(tools.executed, 1n); sameInput(transport.requests[0], transport.requests[1]); sameInput(transport.requests[1], transport.requests[2]); sameInput(transport.requests[3], transport.requests[4]); sameInput(transport.requests[4], transport.requests[5]);
});
test('retry_exhaustion_and_total_budget_preserve_the_provider_failure', async () => {
  for (const budget of [1n, 2n, 10n, null]) {
    const f = setup([]), transport = script(Array.from({length: 6}, () => failure(new ModelError('ServerOverloaded'), true))), tools = new Tools(f.sink), waits: bigint[] = [];
    await assert.rejects(new TurnRunner({...f, transport, tools, limits: {...limits(), model_calls: budget}}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits)), modelError('ServerOverloaded'));
    const expected = budget === null ? 6 : Number(budget < 6n ? budget : 6n); assert.equal(transport.requests.length, expected); assert.equal(waits.length, expected - 1); assert.equal(tools.executed, 0n);
    const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'failed'); assert.ok([...turn?.attempts.values() ?? []].every(attempt => attempt.outcome === 'failed'));
  }
});
test('nontransient_errors_never_retry_and_drain_already_accepted_tools', async () => {
  for (const code of ['Authentication', 'ContextWindowExceeded', 'UsageLimitReached', 'Canceled'] as const) for (const text of ['', 'partial explanation']) {
    const f = setup([]), output: (ModelStreamEvent | ModelError)[] = [begin()]; if (text !== '') output.push({kind: 'textDelta', text}); output.push(...call('unexecuted', '{}'), new ModelError(code));
    const transport = script([{kind: 'stream', events: output}]), tools = new Tools(f.sink), waits: bigint[] = [];
    await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits)), modelError(code));
    assert.equal(transport.requests.length, 1); assert.equal(tools.executed, 1n); assert.deepEqual(waits, []); assert.equal(f.sink.projection.turn(uuid(2))?.attempts.values().next().value?.outcome, 'failed');
  }
});
test('dropping_backoff_releases_owned_stream_and_does_not_start_another_request', {timeout: 1000}, async () => {
  const f = setup([]), transport = script([failure(new ModelError('ServerOverloaded'), true)]), tools = new Tools(f.sink);
  class PendingWait implements RetryWait {
    waits = 0n; readonly entered = Promise.withResolvers<void>(); readonly gate = Promise.withResolvers<void>();
    wait(_delay: bigint, signal?: AbortSignal): Promise<void> {assert.equal(transport.drops, 1n, 'failed stream must be released before backoff'); this.waits++; this.entered.resolve(); return ownedWait(this.gate.promise, signal);}
  }
  const wait = new PendingWait(), controller = new AbortController(), run = new TurnRunner({...f, transport, tools, limits: limits()});
  const operation = run.runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), wait, controller.signal); await wait.entered.promise; assert.equal(wait.waits, 1n); controller.abort(); await assert.rejects(operation);
  assert.equal(transport.requests.length, 1); assert.equal(transport.drops, 1n);
});
