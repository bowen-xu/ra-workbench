// Original tests/runner/scheduling/gate_tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, TurnRunner, type ToolOutput} from '@research-assistant/agent-core/runner';
import type {ToolCall} from '@research-assistant/agent-core/model';
import {setup, Sink, uuid, begin, call, answer, limits} from '../fixture.mts';
import {Barrier, Notify, GateState, GateTools, GatedTransport, gateEvents} from './fixture.mts';
test('parallel_large_results_preserve_full_facts_and_ordered_receipts', {timeout: 2000}, async () => {
  class LargeParallel extends ToolExecutor {
    readonly both = new Barrier(2); readonly secondDone = new Notify(); readonly completed: string[] = []; readonly receipts: string[] = [];
    constructor(readonly sink: Sink) {super();} override supportsParallel(): boolean {return true;} validate(): void {}
    async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
      await this.both.wait(); if (call.callId === 'first') await this.secondDone.notified();
      this.completed.push(call.callId); if (call.callId === 'second') this.secondDone.notifyOne();
      return {content: `${call.callId}:${'🦀'.repeat(80)}`, is_error: false};
    }
    override async resultCommitted(call: ToolCall): Promise<void> {
      const expected = `${call.callId}:${'🦀'.repeat(80)}`;
      assert.ok([...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.completed && item.kind.type === 'toolResult' && item.text === expected));
      this.receipts.push(call.callId);
    }
  }
  const events = [begin(), ...call('first', '{}'), ...call('second', '{}'), {kind: 'completed', reason: 'toolCalls', endTurn: null} as const];
  const f = setup([events, answer()]), tools = new LargeParallel(f.sink);
  await new TurnRunner({...f, tools, limits: {...limits(), tool_output_bytes: 64n}}).run(uuid(2), f.request);
  assert.deepEqual(tools.completed, ['second', 'first']); assert.deepEqual(tools.receipts, ['first', 'second']);
  const views = f.transport.requests[1]?.messages.flatMap(message => message.kind === 'toolResult' ? [[message.callId, message.content] as const] : []); assert.ok(views);
  assert.deepEqual(views.map(([id]) => id), ['first', 'second']);
  assert.ok(views.every(([, text]) => new TextEncoder().encode(text).length <= 64 && text.includes('chars truncated')));
  assert.ok(views[0]?.[1].startsWith('first:') && views[1]?.[1].startsWith('second:')); assert.equal(f.sink.projection.hasUnknownToolOutcome(), false);
});
test('tools_advance_during_pending_stream_read_with_fair_shared_exclusive_gate', {timeout: 2000}, async () => {
  const f = setup([]), state = new GateState(), tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(), answer()], 2);
  await new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request); assert.equal(state.peak, 2n);
  const pos = (entry: string): number => {const index = state.trace.indexOf(entry); assert.ok(index >= 0); return index;};
  assert.ok(pos('start:exclusive') > pos('end:read-a')); assert.ok(pos('start:exclusive') > pos('end:read-b')); assert.ok(pos('start:read-c') > pos('end:exclusive'));
  assert.deepEqual(state.receipts, ['read-a', 'read-b', 'exclusive', 'read-c']); assert.equal(state.abandonedReads, 0n);
  assert.deepEqual(transport.requests[1]?.messages.flatMap(message => message.kind === 'toolResult' ? [message.callId] : []), ['read-a', 'read-b', 'exclusive', 'read-c']);
});
