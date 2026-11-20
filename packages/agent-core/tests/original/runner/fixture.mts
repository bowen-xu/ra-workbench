import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original shared tests/runner.rs fixture at Workbench c54f796.
import assert from 'node:assert/strict';
import {ModelError, ModelTransport, type ModelCapabilities, type ModelRequest, type ModelStream, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import {AgentEvent, ConversationProjection, type EventPayload, type ModelIdentity} from '@research-assistant/agent-core/protocol';
import {ToolExecutor, TurnInputSource, TurnRunner, RunError, type ToolOutput, type RetryWait, type RunLimits, type RunIdSource, type TurnEventSink} from '@research-assistant/agent-core/runner';
import {ownedWait} from '../compaction-hooks-fixture.mts';
export const uuid = (value: number | bigint): string => {const hex = BigInt(value).toString(16).padStart(32, '0'); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;};
export const model = (): ModelIdentity => ({providerId: 'fixture', modelId: 'test', revision: null});
export const begin = (): ModelStreamEvent => ({kind: 'started', responseId: 'response', actualModel: {...model(), modelId: 'actual-test'}});
export const call = (id: string, argumentsJson: string): ModelStreamEvent[] => [{kind: 'toolCallStarted', callId: id, name: 'read'},
  {kind: 'toolArgumentsDelta', callId: id, delta: argumentsJson}, {kind: 'toolCallCompleted', callId: id}];
export const toolResponse = (): ModelStreamEvent[] => [begin(), ...call('call-1', '{}'), {kind: 'completed', reason: 'toolCalls', endTurn: null}];
export const answer = (): ModelStreamEvent[] => [begin(), {kind: 'textDelta', text: 'answer'}, {kind: 'completed', reason: 'stop', endTurn: null}];
export class Stream implements ModelStream, AsyncDisposable {
  readonly #gate = Promise.withResolvers<void>(); #disposed = false;
  constructor(readonly events: ModelStreamEvent[], readonly owner: {drops: bigint}, readonly pending: boolean, readonly reading?: () => void) {}
  async next(signal?: AbortSignal): Promise<ModelStreamEvent | null> {this.reading?.(); if (this.pending) await ownedWait(this.#gate.promise, signal); return this.events.shift() ?? null;}
  async [Symbol.asyncDispose](): Promise<void> {if (this.#disposed) return; this.#disposed = true; this.owner.drops++; this.events.length = 0; this.#gate.resolve();}
}
export class Transport extends ModelTransport {
  readonly requests: ModelRequest[] = []; drops = 0n; failures = 0n; pending = false;
  readonly reading = Promise.withResolvers<void>();
  constructor(readonly responses: ModelStreamEvent[][]) {super();}
  capabilities(): ModelCapabilities {return {vision: true, tools: true, parallelTools: false, reasoningEfforts: []};}
  async start(request: ModelRequest): Promise<ModelStream> {
    this.requests.push(structuredClone(request)); if (this.failures > 0n) {this.failures--; throw new ModelError('Unavailable');}
    const events = this.responses.shift(); if (events === undefined) throw new ModelError('Unavailable');
    return new Stream(events, this, this.pending, () => this.reading.resolve());
  }
}
export class Sink implements TurnEventSink {
  fail = false;
  constructor(readonly projection: ConversationProjection) {}
  async emit(payload: EventPayload): Promise<void> {
    if (this.fail) throw new RunError('EventSink');
    this.projection.apply(AgentEvent.new(uuid(1), this.projection.seq() + 1n, 0n, uuid(4), payload));
  }
}
export class Tools extends ToolExecutor {
  executed = 0n;
  constructor(readonly sink: Sink) {super();}
  validate(call: ToolCall): void {
    if (isOriginalJsonObject(call.arguments) && call.arguments.deny === true) throw new RunError('ToolRejected');
  }
  async authorizeAndExecute(_call: ToolCall): Promise<ToolOutput> {
    const turn = this.sink.projection.turn(uuid(2));
    assert.ok(turn !== undefined && [...turn.items.values()].some(item => item.kind.type === 'toolCall' && item.completed));
    this.executed++; return {content: 'source text', is_error: false};
  }
}
export class Ids implements RunIdSource {
  constructor(public next = 100n) {}
  nextId(): string {const value = this.next; this.next = (this.next + 1n) & ((1n << 64n) - 1n); return uuid(value);}
}
export class RetryRecorder implements RetryWait {
  constructor(readonly delays: bigint[]) {}
  async wait(delay: bigint): Promise<void> {this.delays.push(delay);}
}
export class NoAdditionalInputForTest extends TurnInputSource {
  async hasPending(): Promise<boolean> {return false;}
  async hasPendingOrSeal(): Promise<boolean> {return false;}
  async drain() {return [];}
}
export function setup(responses: ModelStreamEvent[][]) {
  const projection = new ConversationProjection(uuid(1));
  projection.apply(AgentEvent.new(uuid(1), 1n, 0n, uuid(4), {type: 'turnStarted', taskKind: 'regular', turnId: uuid(2), contextSnapshotId: uuid(3), model: model()}));
  const request: ModelRequest = {capturedHistory: null, requestId: uuid(5), model: model(),
    messages: [{kind: 'user', content: [{kind: 'text', text: 'read source'}], sourceItemId: null}],
    tools: [{namespace: null, name: 'read', description: 'Read', parameters: {type: 'object'}}], maxOutputTokens: 100, parallelToolCalls: false, reasoningEffort: null};
  return {transport: new Transport(responses), sink: new Sink(projection), ids: new Ids(), request};
}
export function limits(): RunLimits {return {model_calls: 3n, tool_calls: 4n, output_bytes: 1000n, tool_output_bytes: 1000n, response: {textBytes: 1000n, argumentBytes: 1000n, toolCalls: 4n}};}
export function runner(fixture: ReturnType<typeof setup>, tools: ToolExecutor, bounded = limits()): TurnRunner {return new TurnRunner({...fixture, tools, limits: bounded});}
export const errorCode = (expected: RunError['code']) => (error: unknown): boolean => error instanceof RunError && error.code === expected;
