// Original tests/runner/scheduling/terminal_dispatch.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, ModelTransport, type ModelRequest, type ModelStream, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import {ToolExecutor, TurnRunner, RunError, type ToolOutput} from '@research-assistant/agent-core/runner';
import {setup, uuid, begin, call, limits} from '../fixture.mts';
type Terminal = 'unknown' | 'canceled' | 'fatal';
class Tools extends ToolExecutor {
  readonly started: string[] = [];
  constructor(readonly receiver: Promise<void>, readonly terminal: Terminal) {super();}
  override supportsParallel(): boolean {return true;} validate(): void {}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    this.started.push(call.callId);
    if (call.callId !== 'first') return {content: 'unexpected execution', is_error: false};
    await this.receiver;
    throw this.terminal === 'unknown' ? new RunError('ToolOutcomeUnknown') : this.terminal === 'canceled' ? RunError.fromModel(new ModelError('Canceled')) : new RunError('Budget');
  }
}
class Stream implements ModelStream, AsyncDisposable {
  #sender: (() => void) | null; #disposed = false;
  constructor(readonly events: ModelStreamEvent[], sender: () => void) {this.#sender = sender;}
  async next(): Promise<ModelStreamEvent | null> {
    const event = this.events.shift() ?? null;
    if (event?.kind === 'toolCallCompleted' && event.callId === 'second') {const sender = this.#sender; this.#sender = null; assert.ok(sender); sender();}
    return event;
  }
  async [Symbol.asyncDispose](): Promise<void> {if (this.#disposed) return; this.#disposed = true; this.events.length = 0; this.#sender = null;}
}
class Transport extends ModelTransport {
  #sender: (() => void) | null;
  constructor(sender: () => void) {super(); this.#sender = sender;}
  capabilities() {return {vision: true, tools: true, parallelTools: true, reasoningEfforts: []};}
  async start(_request: ModelRequest): Promise<ModelStream> {
    const sender = this.#sender; this.#sender = null; assert.ok(sender);
    return new Stream([begin(), ...call('first', '{}'), ...call('second', '{}'), {kind: 'completed', reason: 'toolCalls', endTurn: null}], sender);
  }
}
async function scenario(terminal: Terminal): Promise<void> {
  const f = setup([]), channel = Promise.withResolvers<void>(), tools = new Tools(channel.promise, terminal), transport = new Transport(channel.resolve);
  await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request), (error: unknown) => error instanceof RunError && (terminal === 'unknown' ? error.code === 'ToolOutcomeUnknown' : terminal === 'fatal' ? error.code === 'Budget' : error.code === 'Model' && error.modelError?.code === 'Canceled'));
  assert.deepEqual(tools.started, ['first']);
  const turn = f.sink.projection.turn(uuid(2)), second = [...turn?.items.values() ?? []].find(item => item.kind.type === 'toolCall' && item.kind.providerCallId === 'second');
  assert.ok(second?.kind.type === 'toolCall', 'second intent must remain durable'); const secondId = second.kind.callId;
  assert.ok([...turn?.items.values() ?? []].some(item => item.completed && item.text.includes('tool_not_started') && item.kind.type === 'toolResult' && item.kind.isError === true && item.kind.callId === secondId));
}
test('unknown_prevents_new_parallel_effect_and_keeps_unstarted_history', {timeout: 2000}, async () => {await scenario('unknown');});
test('cancellation_prevents_new_parallel_effect_and_keeps_unstarted_history', {timeout: 2000}, async () => {await scenario('canceled');});
test('fatal_prevents_new_parallel_effect_and_keeps_unstarted_history', {timeout: 2000}, async () => {await scenario('fatal');});
