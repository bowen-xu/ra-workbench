// Original tests/runner/scheduling.rs shared owners and gate, Workbench c54f796.
import assert from 'node:assert/strict';
import {setImmediate as yieldNow} from 'node:timers/promises';
import {ModelError, ModelTransport, type ModelRequest, type ModelStream, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import {ToolExecutor, RunError, ToolOutcomeDiagnostic, type ToolOutput} from '@research-assistant/agent-core/runner';
import {Barrier, Notify, ownedWait} from '../../compaction-hooks-fixture.mts';
import {Sink, uuid, begin, call} from '../fixture.mts';
export {Barrier, Notify, yieldNow};
export class GateState {
  active = 0n; peak = 0n; finished = 0n;
  readonly pair = new Barrier(2); readonly changed = new Notify();
  readonly trace: string[] = []; readonly receipts: string[] = [];
  rejectReceipt = false; diagnosticReceipt = false; cancelFirst = false; cancelSecond = false;
  waitForStreamClose = false; unknownSecond = false; streamClosed = false; abandonedReads = 0n;
}
export function admitted(sink: Sink, providerCallId: string): boolean {
  return [...sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.completed && item.kind.type === 'toolCall' && item.kind.providerCallId === providerCallId);
}
export class GateTools extends ToolExecutor {
  constructor(readonly state: GateState, readonly sink: Sink) {super();}
  override supportsParallel(call: ToolCall): boolean {return call.arguments !== null && typeof call.arguments === 'object' && !Array.isArray(call.arguments) && call.arguments.parallel === true;}
  validate(): void {}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    const state = this.state; assert.equal(admitted(this.sink, call.callId), true);
    const active = ++state.active; if (active > state.peak) state.peak = active;
    if (!this.supportsParallel(call)) {assert.equal(active, 1n); assert.deepEqual(state.receipts, ['read-a', 'read-b'], 'exclusive work waits for durable read results and receipts');}
    if (call.callId === 'read-c') assert.ok(state.receipts.includes('exclusive'));
    state.trace.push(`start:${call.callId}`);
    if (call.arguments !== null && typeof call.arguments === 'object' && !Array.isArray(call.arguments) && call.arguments.pair === true) await state.pair.wait();
    await yieldNow(); if (call.callId === 'read-a') await yieldNow();
    while (state.waitForStreamClose && !state.streamClosed) await yieldNow();
    // Preserve the owner dependency on actual model stream disposal.
    if (call.callId === 'read-a' && (state.unknownSecond || state.cancelSecond)) while (!state.streamClosed) await yieldNow();
    if (call.callId === 'read-b' && (state.unknownSecond || state.cancelSecond)) while (!admitted(this.sink, 'exclusive')) await yieldNow();
    state.trace.push(`end:${call.callId}`); state.active--; state.finished++; state.changed.notifyOne();
    if (call.callId === 'read-a' && state.cancelFirst) throw RunError.fromModel(new ModelError('Canceled'));
    if (call.callId === 'read-b' && state.unknownSecond) throw new RunError('ToolOutcomeUnknown');
    if (call.callId === 'read-b' && state.cancelSecond) throw RunError.fromModel(new ModelError('Canceled'));
    return {content: call.callId, is_error: false};
  }
  override async resultCommitted(call: ToolCall): Promise<void> {
    if (this.state.diagnosticReceipt) throw new RunError('ToolOutcomeUnknownDiagnostic', ToolOutcomeDiagnostic.tryFromValue({code: 'TOOL_RECEIPT_UNCONFIRMED', phase: 'result-ack', safeCause: 'owner_ack_failed', callId: call.callId}));
    if (this.state.rejectReceipt) throw new RunError('EventSink');
    this.state.receipts.push(call.callId); this.state.changed.notifyOne();
  }
}
export class GatedStream implements ModelStream, AsyncDisposable {
  readonly #close = new AbortController(); #disposed = false;
  constructor(readonly state: GateState, readonly events: ModelStreamEvent[], readonly gate: boolean, readonly gateTarget: number) {}
  async next(signal?: AbortSignal): Promise<ModelStreamEvent | null> {
    let pending = false;
    try {
      const first = this.events[0];
      if (this.gate && this.gateTarget === 4) {
        const required = first?.kind === 'toolCallStarted' ? first.callId === 'exclusive' ? 'read-b' : first.callId === 'read-c' ? 'exclusive' : null : null;
        if (required !== null) {while (!this.state.receipts.includes(required)) {pending = true; await ownedWait(this.state.changed.notified(this.#close.signal), signal);} pending = false;}
      }
      if (first?.kind === 'toolCallStarted' && first.callId === 'read-b') assert.ok(this.state.trace.includes('start:read-a'), 'item.done must dispatch before reading the next call');
      if (this.gate && first?.kind === 'completed') {
        while (this.state.finished < BigInt(this.gateTarget)) {pending = true; await ownedWait(this.state.changed.notified(this.#close.signal), signal);} pending = false;
      }
      return this.events.shift() ?? null;
    } finally {
      // Original PendingReadGuard::drop counts an abandoned pending read, not a normal return.
      if (pending) this.state.abandonedReads++;
    }
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.#disposed) return; this.#disposed = true; this.state.streamClosed = true; this.#close.abort();
  }
}
export class GatedTransport extends ModelTransport {
  readonly requests: ModelRequest[] = [];
  constructor(readonly state: GateState, readonly responses: ModelStreamEvent[][], readonly gateTarget: number) {super();}
  capabilities() {return {vision: true, tools: true, parallelTools: false, reasoningEfforts: []};}
  async start(request: ModelRequest): Promise<ModelStream> {
    const gate = this.requests.length === 0; this.requests.push(structuredClone(request));
    const events = this.responses.shift(); if (events === undefined) throw new Error('original scripted response missing');
    return new GatedStream(this.state, events, gate, this.gateTarget);
  }
}
export function gateEvents(includeReadC = true, endTurn: boolean | null = true): ModelStreamEvent[] {
  const events = [begin()];
  for (const [id, args] of [['read-a', '{"parallel":true,"pair":true}'], ['read-b', '{"parallel":true,"pair":true}'], ['exclusive', '{}']] as const) events.push(...call(id, args));
  if (includeReadC) events.push(...call('read-c', '{"parallel":true}'));
  events.push({kind: 'completed', reason: 'toolCalls', endTurn}); return events;
}
