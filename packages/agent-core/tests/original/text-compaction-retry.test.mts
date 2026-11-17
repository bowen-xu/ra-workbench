// Original context/text_compaction_retry_tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, ModelTransport, type ModelRequest, type ModelStream, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {TextCompactionStrategy} from '../../src/context/text-compaction.mts';
import {prepareCompaction, CompactionFailure} from '../../src/context/compaction-strategy.mts';
import {ContextAccounting, Utf8JsonTokenEstimator} from '../../src/context/accounting.mts';
import {removeOldest, type MutableCompactionRequest} from '../../src/context/text-compaction-retry.mts';
import type {RetryWait} from '../../src/runner/contracts.mts';
import type {RetryPolicy} from '../../src/resilience.mts';
import {request, events, transport, Stream, capabilities, type Transport} from './text-compaction-fixture.mts';
import {ownedWait} from './compaction-hooks-fixture.mts';
class Scripted extends ModelTransport {
  readonly requests: ModelRequest[] = [];
  constructor(readonly failures: (ModelError | null)[]) {super();}
  capabilities() {return capabilities();}
  async start(request: ModelRequest): Promise<ModelStream> {
    this.requests.push(structuredClone(request)); const failure = this.failures.shift(); if (failure === undefined) throw new Error('bounded attempts'); if (failure !== null) throw failure;
    return new Stream(events(), false, {dropped: false});
  }
}
class Wait implements RetryWait {readonly delays: bigint[] = []; async wait(delay: bigint): Promise<void> {this.delays.push(delay);}}
const retryPolicy = (): RetryPolicy => ({max_attempts: 2, base_delay_ms: 5n, max_delay_ms: 10n});
const code = (expected: ModelError['code']) => (error: unknown): boolean => error instanceof CompactionFailure && error.code === 'Model' && error.modelError?.code === expected;
test('dropping_backoff_cannot_issue_another_request', {timeout: 1000}, async () => {
  class PendingWait implements RetryWait {
    readonly started = Promise.withResolvers<void>(); readonly gate = Promise.withResolvers<void>();
    wait(_delay: bigint, signal?: AbortSignal): Promise<void> {this.started.resolve(); return ownedWait(this.gate.promise, signal);}
  }
  const input = request(), provider = new Scripted([new ModelError('Unavailable'), null]), wait = new PendingWait();
  const strategy = TextCompactionStrategy.new(provider, input.binding).withRetryPolicy(retryPolicy(), wait), controller = new AbortController();
  const operation = prepareCompaction(strategy, input, controller.signal); await wait.started.promise;
  assert.equal(provider.requests.length, 1); controller.abort(); await assert.rejects(operation);
  assert.equal(provider.requests.length, 1); assert.equal(provider.failures.length, 1);
});
test('retry_discards_partial_summary_before_success', async () => {
  class Broken implements ModelStream, AsyncDisposable {
    constructor(readonly queue: ModelStreamEvent[]) {}
    async next(): Promise<ModelStreamEvent | null> {const next = this.queue.shift(); if (next === undefined) throw new ModelError('Unavailable'); return next;}
    async [Symbol.asyncDispose](): Promise<void> {this.queue.length = 0;}
  }
  class Partial extends ModelTransport {
    constructor(readonly inner: Scripted) {super();} capabilities() {return this.inner.capabilities();}
    async start(request: ModelRequest): Promise<ModelStream> {
      if (this.inner.requests.length === 0) {this.inner.requests.push(structuredClone(request)); const first = events()[0]; if (first === undefined) throw new Error('started'); return new Broken([first, {kind: 'textDelta', text: 'discarded partial'}]);}
      return this.inner.start(request);
    }
  }
  const input = request(), inner = new Scripted([null]);
  const strategy = TextCompactionStrategy.new(new Partial(inner), input.binding).withRetryPolicy(retryPolicy(), new Wait());
  const candidate = await prepareCompaction(strategy, input); assert.deepEqual(candidate.output, {kind: 'text_summary', value: 'progress with paper:v3#paragraph-4'}); assert.equal(inner.requests.length, 2);
});
test('context_shrink_preserves_instructions_prompt_and_removes_tool_pairs', async () => {
  const input = request(), provider = new Scripted([new ModelError('ContextWindowExceeded'), new ModelError('ContextWindowExceeded'), null]);
  const strategy = TextCompactionStrategy.new(provider, input.binding); await prepareCompaction(strategy, input);
  assert.deepEqual(provider.requests.map(request => request.messages.length), [5, 4, 2]);
  assert.deepEqual(provider.requests[2]?.messages[0], {kind: 'system', text: 'current research rules'});
  assert.deepEqual(provider.requests[2]?.messages[1], {kind: 'user', content: [{kind: 'text', text: strategy.textCompactionPrompt()}], sourceItemId: null}); assert.equal(input.source.messages.length, 4);
});
test('shrinking_resets_transient_retry_budget', async () => {
  const input = request(), provider = new Scripted([new ModelError('Unavailable'), new ModelError('ContextWindowExceeded'), new ModelError('Unavailable'), null]), wait = new Wait();
  await prepareCompaction(TextCompactionStrategy.new(provider, input.binding).withRetryPolicy(retryPolicy(), wait), input);
  assert.deepEqual(wait.delays, [5n, 5n]); assert.equal(provider.requests.length, 4);
});
test('terminal_errors_never_shrink_or_retry_and_transient_errors_are_bounded', async () => {
  for (const error of ['Authentication', 'Canceled', 'UsageLimitReached', 'InvalidRequest', 'Unavailable'] as const) {
    const input = request(), provider = new Scripted([new ModelError(error), new ModelError(error)]);
    const strategy = TextCompactionStrategy.new(provider, input.binding).withRetryPolicy(retryPolicy(), new Wait());
    await assert.rejects(prepareCompaction(strategy, input), code(error)); assert.equal(provider.requests.length, error === 'Unavailable' ? 2 : 1); assert.ok(provider.requests.every(request => request.messages.length === 5));
  }
});
test('capacity_error_with_only_rules_and_handoff_is_terminal', async () => {
  const source = request(), input = {...source, source: {...source.source, messages: source.source.messages.slice(0, 1)}};
  const provider = new Scripted([new ModelError('ContextWindowExceeded')]);
  await assert.rejects(prepareCompaction(TextCompactionStrategy.new(provider, input.binding), input), code('ContextWindowExceeded')); assert.equal(provider.requests.length, 1);
});
test('known_local_capacity_shrinks_before_network_io', async () => {
  class Accounted extends ModelTransport {
    constructor(readonly inner: Transport, readonly accounting: ContextAccounting) {super();}
    capabilities() {return this.inner.capabilities();} override contextAccounting() {return this.accounting;}
    start(request: ModelRequest): Promise<ModelStream> {return this.inner.start(request);}
  }
  const source = request(), messages = [...source.source.messages]; messages.splice(1, 0, {kind: 'user', content: [{kind: 'text', text: 'old'.repeat(2000)}], sourceItemId: null});
  const input = {...source, source: {...source.source, messages}}, inner = transport(events());
  const provider = new Accounted(inner, new ContextAccounting({model: input.binding.model, unknown_window_trigger_tokens: null,
    budget: {context_window_tokens: 400n, effective_percent: 100, configured_trigger_tokens: null, output_reserve_tokens: 0n}, estimator: new Utf8JsonTokenEstimator()}));
  await prepareCompaction(TextCompactionStrategy.new(provider, input.binding), input); assert.equal(inner.requests.length, 1); assert.equal(inner.requests[0]?.messages.length, 5);
});
test('over_window_shrinking_preserves_developer_authority_and_handoff_prompt', () => {
  const source: MutableCompactionRequest = {...request().source, messages: [{kind: 'system', text: 'base'}, {kind: 'developer', text: 'trusted guidance'},
    {kind: 'user', content: [{kind: 'text', text: 'old history'}], sourceItemId: null}, {kind: 'user', content: [{kind: 'text', text: 'handoff prompt'}], sourceItemId: null}]};
  assert.equal(removeOldest(source), true); assert.equal(source.messages.length, 3); assert.deepEqual(source.messages[1], {kind: 'developer', text: 'trusted guidance'}); assert.equal(removeOldest(source), false);
});
