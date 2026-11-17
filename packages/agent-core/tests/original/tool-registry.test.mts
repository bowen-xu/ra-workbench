// Original tool_registry.rs inline assertions, Workbench c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToolRegistration, ToolRegistry, ToolRegistryError} from '@research-assistant/agent-core/tool-registry';
import {RunError, ToolExecutor, ToolNameResolution, type ToolOutput} from '@research-assistant/agent-core/runner';
import type {ToolCall, ToolDefinition} from '@research-assistant/agent-core/model';
class Fake extends ToolExecutor {
  readonly toolName: string; calls = 0n; receipts = 0n;
  constructor(name: string) {super(); this.toolName = name;}
  override resolveQualifiedName(_namespace: string | null, name: string): ToolNameResolution {return name === this.toolName ? ToolNameResolution.Registered : ToolNameResolution.NotFound;}
  override validate(call: ToolCall): void {if (call.name !== this.toolName) throw new RunError('ToolRejected');}
  override async authorizeAndExecute(_call: ToolCall): Promise<ToolOutput> {this.calls++; return {content: 'ok', is_error: false};}
  override async resultCommitted(_call: ToolCall): Promise<void> {this.receipts++;}
}
const definition = (name: string): ToolDefinition => ({namespace: null, name, description: `Run ${name}`, parameters: {type: 'object'}});
const call = (name: string): ToolCall => ({namespace: null, rawArgumentsJson: null, callId: 'call', name, arguments: {}});
const missing = (error: unknown): boolean => error instanceof RunError && error.code === 'ToolNotFound';
test('definitions_and_all_execution_phases_share_exact_name_ownership', async () => {
  const first = new Fake('first'), second = new Fake('second');
  const registry = ToolRegistry.fromRegistrations([ToolRegistration.new([definition('first')], first), ToolRegistration.new([definition('second')], second)]);
  assert.deepEqual(registry.definitions().map(tool => tool.name), ['first', 'second']);
  registry.validate(call('second')); await registry.authorizeAndExecute(call('second')); await registry.resultCommitted(call('second'));
  assert.equal(first.calls, 0n); assert.equal(second.calls, 1n); assert.equal(second.receipts, 1n);
  assert.throws(() => registry.validate(call('missing')));
  const foreign = {...call('second'), namespace: 'other'};
  assert.throws(() => registry.validate(foreign), missing); await assert.rejects(registry.authorizeAndExecute(foreign), missing);
  assert.equal(second.calls, 1n);
});
test('duplicate_or_invalid_definitions_fail_registry_construction', () => {
  const owner = new Fake('same');
  assert.throws(() => ToolRegistry.fromRegistrations([ToolRegistration.new([definition('same'), definition('same')], owner)]), error => error instanceof ToolRegistryError && error.code === 'DuplicateName' && error.toolName === 'same');
  assert.throws(() => ToolRegistry.fromRegistrations([ToolRegistration.new([{...definition('valid'), parameters: []}], owner)]), error => error instanceof ToolRegistryError && error.code === 'InvalidDefinition');
});
test('registry_keeps_executor_validation_after_name_routing', async () => {
  const owner = new Fake('strict');
  const registry = ToolRegistry.fromRegistrations([ToolRegistration.new([definition('strict')], owner)]);
  assert.throws(() => registry.validate(call('other'))); await assert.rejects(registry.authorizeAndExecute(call('other'))); assert.equal(owner.calls, 0n);
  registry.validate(call('strict')); await registry.authorizeAndExecute(call('strict')); assert.equal(owner.calls, 1n);
});
test('same_name_in_separate_namespaces_uses_its_exact_owner', async () => {
  const plain = new Fake('read'), first = new Fake('read'), second = new Fake('read'), empty = new Fake('read');
  const registry = ToolRegistry.fromRegistrations([ToolRegistration.new([definition('read')], plain),
    ToolRegistration.new([{...definition('read'), namespace: 'one'}], first), ToolRegistration.new([{...definition('read'), namespace: 'two'}], second),
    ToolRegistration.new([{...definition('read'), namespace: ''}], empty)]);
  assert.equal(registry.resolveQualifiedName('one', 'read'), ToolNameResolution.Registered);
  assert.equal(registry.resolveQualifiedName('foreign', 'read'), ToolNameResolution.NotFound);
  for (const namespace of [null, 'one', 'two', '']) {const tool = {...call('read'), namespace}; registry.validate(tool); await registry.authorizeAndExecute(tool); await registry.resultCommitted(tool);}
  for (const owner of [plain, first, second, empty]) {assert.equal(owner.calls, 1n); assert.equal(owner.receipts, 1n);}
  await assert.rejects(registry.authorizeAndExecute({...call('read'), namespace: 'foreign'}), missing);
});
test('namespaced_registration_cannot_grant_a_flat_only_owner', async () => {
  class FlatOnly extends ToolExecutor {
    override validate(_call: ToolCall): void {assert.fail('must not validate');}
    override async authorizeAndExecute(_call: ToolCall): Promise<ToolOutput> {assert.fail('must not execute');}
  }
  const registry = ToolRegistry.fromRegistrations([ToolRegistration.new([{...definition('read'), namespace: 'group'}], new FlatOnly())]);
  const tool = {...call('read'), namespace: 'group'};
  assert.equal(registry.resolveQualifiedName('group', 'read'), ToolNameResolution.NotFound);
  assert.throws(() => registry.validate(tool), missing); await assert.rejects(registry.authorizeAndExecute(tool), missing);
});
