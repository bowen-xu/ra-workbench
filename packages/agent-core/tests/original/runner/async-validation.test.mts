// Node migration regression: awaited validation keeps the original acceptance,
// feedback and execution ordering when a host reads an asynchronous database.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ModelStreamEvent, ToolCall} from '@research-assistant/agent-core/model';
import {ToolRegistration, ToolRegistry} from '@research-assistant/agent-core/tool-registry';
import {RunError, ToolExecutor, type ToolOutput} from '@research-assistant/agent-core/runner';
import {setup, runner, Sink, uuid, begin, call, answer, errorCode} from './fixture.mts';

class AsyncTools extends ToolExecutor {
  readonly executions: string[] = [];
  constructor(readonly sink: Sink) {super();}
  async validate(selected: ToolCall): Promise<void> {
    await setImmediate();
    assert.ok([...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item =>
      item.accepted && item.completed && item.kind.type === 'toolCall' && item.kind.providerCallId === selected.callId));
    if (isJsonObject(selected.arguments) && selected.arguments.deny === true) throw new RunError('ToolRejected');
    if (isJsonObject(selected.arguments) && selected.arguments.maxChars === 13500n) throw new RunError('ToolArguments', 'Use at most 8000 characters.');
  }
  async authorizeAndExecute(selected: ToolCall): Promise<ToolOutput> {
    this.executions.push(selected.callId); return {content: 'body', is_error: false};
  }
}
const response = (id: string, argumentsJson: string): ModelStreamEvent[] => [
  begin(), ...call(id, argumentsJson), {kind: 'completed', reason: 'toolCalls', endTurn: null},
];
test('asynchronous_validation_is_accepted_and_paired_before_model_correction', async () => {
  const f = setup([response('oversize', '{"maxChars":13500}'), response('corrected', '{}'), answer()]);
  const owner = new AsyncTools(f.sink), registry = ToolRegistry.fromRegistrations([ToolRegistration.new(f.request.tools, owner)]);
  const result = await runner(f, registry).run(uuid(2), f.request);
  assert.deepEqual(owner.executions, ['corrected']);
  assert.ok(result.messages.some(message => message.kind === 'toolResult' && message.callId === 'oversize' && message.isError && message.content.includes('invalid_tool_arguments')));
  assert.equal(f.sink.projection.turn(uuid(2))?.outcome, 'completed');
});
test('asynchronous_validation_rejection_never_dispatches_the_accepted_call', async () => {
  const f = setup([response('denied', '{"deny":true}')]);
  const owner = new AsyncTools(f.sink), registry = ToolRegistry.fromRegistrations([ToolRegistration.new(f.request.tools, owner)]);
  await assert.rejects(runner(f, registry).run(uuid(2), f.request), errorCode('ToolRejectionDiagnostic'));
  assert.deepEqual(owner.executions, []);
  assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item =>
    item.kind.type === 'toolResult' && item.completed && item.text.includes('tool_not_started')));
});
test('registry_finalization_waits_for_asynchronous_owner_validation', async () => {
  const rejected = new RunError('ToolRejected');
  class FinalizationTools extends ToolExecutor {
    override async finalizationCall(): Promise<ToolCall> {return {namespace: null, rawArgumentsJson: null, callId: 'final', name: 'read', arguments: {}};}
    async validate(): Promise<void> {await setImmediate(); throw rejected;}
    async authorizeAndExecute(): Promise<ToolOutput> {assert.fail('rejected finalization must not execute');}
  }
  const f = setup([]), registry = ToolRegistry.fromRegistrations([ToolRegistration.new(f.request.tools, new FinalizationTools())]);
  await assert.rejects(registry.finalizationCall(), cause => cause === rejected);
});
