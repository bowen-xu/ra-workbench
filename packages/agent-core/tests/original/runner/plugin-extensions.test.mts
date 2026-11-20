import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original tests/runner/plugin_extensions.rs assertion, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, RunError, type ToolOutput} from '@research-assistant/agent-core/runner'; import type {ToolCall} from '@research-assistant/agent-core/model';
import {OwnedToolRegistration, ToolRegistry} from '@research-assistant/agent-core/tool-registry';
import {setup, runner, uuid, answer, toolResponse, errorCode} from './fixture.mts';
class SharedTools extends ToolExecutor {
  executed = 0n;
  validate(call: ToolCall): void {if (isOriginalJsonObject(call.arguments) && call.arguments.deny === true) throw new RunError('ToolRejected');}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.validate(call); this.executed++; return {content: 'shared owner', is_error: false};}
}
test('selected_provider_registrations_freeze_the_actual_request_without_granting_every_available_tool', async () => {
  const shared = new SharedTools(), available = ['read', 'metadata', 'unselected'].map(name => OwnedToolRegistration.new([{namespace: null, name, description: 'Synthetic shared tool', parameters: {type: 'object'}}], shared));
  const first = ToolRegistry.fromRegistrations(available.slice(0, 2).map(owner => owner.borrowed())), second = ToolRegistry.fromRegistrations(available.slice(0, 1).map(owner => owner.borrowed()));
  assert.equal(first.definitions().length, 2); assert.equal(second.definitions().length, 1);
  await assert.rejects(first.authorizeAndExecute({namespace: null, rawArgumentsJson: null, callId: 'unselected-call', name: 'unselected', arguments: {}}), errorCode('ToolNotFound')); assert.equal(shared.executed, 0n);
  const f = setup([toolResponse(), answer()]); await runner(f, first).run(uuid(2), {...f.request, tools: first.definitions()});
  for (const request of f.transport.requests) assert.deepEqual(request.tools.map(tool => tool.name), ['read', 'metadata']);
  const s = setup([toolResponse(), answer()]); await runner(s, second).run(uuid(2), {...s.request, tools: second.definitions()});
  for (const request of s.transport.requests) assert.deepEqual(request.tools.map(tool => tool.name), ['read']); assert.equal(shared.executed, 2n);
  const rejected: ToolCall = {namespace: null, rawArgumentsJson: null, callId: 'denied-call', name: 'read', arguments: {deny: true}};
  assert.throws(() => second.validate(rejected), errorCode('ToolRejected')); await assert.rejects(second.authorizeAndExecute(rejected), errorCode('ToolRejected')); assert.equal(shared.executed, 2n);
});
