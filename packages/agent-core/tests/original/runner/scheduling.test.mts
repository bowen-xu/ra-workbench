// Original tests/runner/scheduling.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import type {ModelRequest, ModelResponse} from '@research-assistant/agent-core/model';
import {TurnRunner, ToolExecutor, SamplingContext, type ToolOutput} from '@research-assistant/agent-core/runner';
import {setup, uuid, answer, begin, call, limits, RetryRecorder, NoAdditionalInputForTest} from './fixture.mts';
import {GateState, GateTools, GatedTransport, gateEvents} from './scheduling/fixture.mts';
test('conflicting_tools_finish_before_the_model_stream_closes', {timeout: 2000}, async () => {
  const f = setup([]), state = new GateState(), tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(), answer()], 4);
  await new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request);
  assert.equal(state.abandonedReads, 0n); assert.deepEqual(state.receipts, ['read-a', 'read-b', 'exclusive', 'read-c']);
  const next = transport.requests[1]; assert.ok(next);
  assert.deepEqual(next.messages.flatMap(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' ? ['call'] : message.kind === 'toolResult' ? ['result'] : []), ['call', 'call', 'call', 'call', 'result', 'result', 'result', 'result']);
});
test('in_stream_results_preserve_response_usage_baseline_and_live_context', {timeout: 2000}, async () => {
  const count = (request: ModelRequest): number => request.messages.filter(item => item.kind === 'toolResult').length;
  class Observer extends SamplingContext {
    readonly trace: [string, number][] = [];
    override async observeItem(_turn: string, request: ModelRequest): Promise<void> {this.trace.push(['item', count(request)]);}
    override async observeResponse(_turn: string, request: ModelRequest, _response: ModelResponse): Promise<void> {this.trace.push(['response', count(request)]);}
    override async observeToolResult(_turn: string, request: ModelRequest): Promise<void> {this.trace.push(['tool', count(request)]);}
    async prepare(_turn: string, request: ModelRequest, _followup: boolean) {return {request, compacted: false};}
  }
  const f = setup([]), state = new GateState(), tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(), answer()], 4), observer = new Observer();
  await new TurnRunner({...f, transport, tools, limits: limits()}).runWithSamplingContext(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder([]), observer);
  const trace = observer.trace, first = trace.findIndex(([kind, n]) => kind === 'response' && n === 0); assert.ok(first >= 0);
  assert.ok(trace.slice(0, first).some(([kind, n]) => kind === 'tool' && n === 4)); assert.deepEqual(trace[first + 1], ['item', 4]);
  assert.equal(trace.filter(([kind]) => kind === 'tool').length, 4); assert.ok(trace.slice(first + 2).some(([kind, n]) => kind === 'response' && n === 4));
});
test('dependent_exclusive_queries_are_seeded_then_observe_committed_predecessor_results', async () => {
  // The Rust owner implements both traits; the observer forwards to that same owned state.
  class LiveContext extends ToolExecutor {
    current: ModelRequest | null = null;
    validate(): void {}
    async authorizeAndExecute(): Promise<ToolOutput> {assert.ok(this.current, 'item observer seeds first query'); return {content: String(this.current.messages.filter(message => message.kind === 'toolResult').length), is_error: false};}
    async observeItem(_turn: string, request: ModelRequest): Promise<void> {this.current = structuredClone(request);}
  }
  class Observer extends SamplingContext {
    constructor(readonly owner: LiveContext) {super();}
    override observeItem(turn: string, request: ModelRequest): Promise<void> {return this.owner.observeItem(turn, request);}
    override observeResponse(turn: string, request: ModelRequest, _response: ModelResponse): Promise<void> {return this.owner.observeItem(turn, request);}
    override observeToolResult(turn: string, request: ModelRequest): Promise<void> {return this.owner.observeItem(turn, request);}
    async prepare(_turn: string, request: ModelRequest, _followup: boolean) {return {request, compacted: false};}
  }
  const events = [begin(), ...call('first-query', '{}'), ...call('dependent-query', '{}'), {kind: 'completed', reason: 'toolCalls', endTurn: null} as const];
  const f = setup([events, answer()]), owner = new LiveContext();
  await new TurnRunner({...f, tools: owner, limits: limits()}).runWithSamplingContext(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder([]), new Observer(owner));
  assert.deepEqual(f.transport.requests[1]?.messages.flatMap(message => message.kind === 'toolResult' ? [message.content] : []), ['0', '1']);
});
