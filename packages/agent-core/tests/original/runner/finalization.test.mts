// Original tests/runner/finalization.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, type ToolOutput} from '@research-assistant/agent-core/runner'; import type {ToolCall} from '@research-assistant/agent-core/model';
import {setup, runner, uuid, answer} from './fixture.mts';
class Finalizer extends ToolExecutor {
  attempted = 0n;
  override async finalizationCall(): Promise<ToolCall | null> {return this.attempted === 0n ? {namespace: null, rawArgumentsJson: null, callId: 'host-finalization', name: 'read', arguments: {}} : null;}
  validate(): void {}
  async authorizeAndExecute(): Promise<ToolOutput> {this.attempted++; return {content: 'file delivery unconfirmed; do not replay', is_error: true};}
}
test('host_finalization_uses_durable_tool_feedback_and_model_continuation_before_finishing', async () => {
  const f = setup([answer(), answer()]), tools = new Finalizer(); await runner(f, tools).run(uuid(2), f.request);
  assert.equal(tools.attempted, 1n); assert.equal(f.transport.requests.length, 2);
  assert.ok(f.transport.requests[1]?.messages.some(message => message.kind === 'toolResult' && message.callId === 'host-finalization' && message.isError && message.content.includes('unconfirmed')));
  const turn = f.sink.projection.turn(uuid(2)), messages = turn?.itemOrder.map(id => turn.items.get(id)).filter(item => item?.kind.type === 'assistantMessage');
  assert.equal(messages?.[0]?.phase, 'finalAnswer'); assert.equal(messages?.[1]?.phase, 'finalAnswer'); assert.equal(turn?.outcome, 'completed');
});
