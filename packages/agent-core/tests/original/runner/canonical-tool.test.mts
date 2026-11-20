import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original tests/runner/canonical_tool.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, RunError, type ToolOutput} from '@research-assistant/agent-core/runner';
import type {ToolCall, ModelStreamEvent} from '@research-assistant/agent-core/model';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ToolRegistration, ToolRegistry} from '@research-assistant/agent-core/tool-registry';
import {setup, runner, Sink, uuid, begin, answer, errorCode} from './fixture.mts';
function field(value: JsonValue, key: string): JsonValue | undefined {return isOriginalJsonObject(value) ? value[key] : undefined;}
export function correctedRoute(name: string, raw: string, namespace: string | null): ModelStreamEvent[] {return [begin(),
  {kind: 'toolCallStarted', callId: 'canonical-call', name: 'read'}, {kind: 'toolArgumentsDelta', callId: 'canonical-call', delta: '{"value":"draft"}'},
  {kind: 'outputItemDone', item: {canonicalItemId: null, native: null, normalized: {type: 'toolCall', callId: 'canonical-call', name, rawArgumentsJson: raw, namespace}}},
  {kind: 'completed', reason: 'toolCalls', endTurn: null}];}
class CanonicalTools extends ToolExecutor {
  effects = 0n; receipts = 0n;
  constructor(readonly sink: Sink, readonly expected: string) {super();}
  validate(call: ToolCall): void {
    assert.deepEqual(call.arguments, {value: 'done'});
    assert.ok([...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.accepted && item.completed && item.text === this.expected && item.kind.type === 'toolCall' && item.kind.providerCallId === 'canonical-call'));
  }
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.validate(call); this.effects++; return {content: 'completed effect', is_error: false};}
  override async resultCommitted(): Promise<void> {this.receipts++;}
}
test('canonical_done_parameters_are_recorded_and_authorized_once_before_followup', async () => {
  const raw = ' {"value":"done"} ', f = setup([correctedRoute('read', raw, null), answer()]), tools = new CanonicalTools(f.sink, raw);
  await runner(f, tools).run(uuid(2), f.request); assert.equal(tools.effects, 1n); assert.equal(tools.receipts, 1n); assert.equal(f.transport.requests.length, 2);
  const messages = f.transport.requests[1]?.messages ?? [];
  assert.ok(messages.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.rawArgumentsJson === raw));
  assert.equal(messages.filter(message => message.kind === 'toolResult' && message.callId === 'canonical-call' && !message.isError).length, 1);
  const turn = f.sink.projection.turn(uuid(2)); assert.equal([...turn?.items.values() ?? []].filter(item => item.kind.type === 'toolCall').length, 1); assert.equal(turn?.outcome, 'completed');
});
test('invalid_canonical_parameters_get_feedback_without_executing_valid_draft', async () => {
  const f = setup([correctedRoute('read', '{', null), answer()]), tools = new CanonicalTools(f.sink, '{'); await runner(f, tools).run(uuid(2), f.request);
  assert.equal(tools.effects, 0n); assert.equal(tools.receipts, 0n); assert.equal(f.transport.requests.length, 2);
  const messages = f.transport.requests[1]?.messages ?? [];
  assert.ok(messages.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.rawArgumentsJson === '{'));
  assert.ok(messages.some(message => message.kind === 'toolResult' && message.callId === 'canonical-call' && message.isError && message.content.includes('invalid_tool_arguments')));
  const turn = f.sink.projection.turn(uuid(2)); assert.equal([...turn?.items.values() ?? []].find(item => item.kind.type === 'toolCall')?.text, '{'); assert.equal(turn?.outcome, 'completed');
});
class RouteOwner extends ToolExecutor {
  validated = 0n; effects = 0n; receipts = 0n;
  constructor(readonly toolName: string, readonly sink: Sink) {super();}
  validate(call: ToolCall): void {
    assert.equal(call.name, this.toolName); assert.ok([...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.accepted && item.completed && item.kind.type === 'toolCall' && item.kind.name === this.toolName));
    this.validated++; if (field(call.arguments, 'deny') === true) throw new RunError('ToolRejected'); if (field(call.arguments, 'value') !== 'done') throw new RunError('ToolArguments', 'The final route requires value=done.');
  }
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {assert.equal(call.name, this.toolName); assert.deepEqual(call.arguments, {value: 'done'}); this.effects++; return {content: 'final route effect', is_error: false};}
  override async resultCommitted(call: ToolCall): Promise<void> {assert.equal(call.name, this.toolName); this.receipts++;}
}
function routes(read: RouteOwner, write: RouteOwner): ToolRegistry {return ToolRegistry.fromRegistrations([read, write].map(owner => ToolRegistration.new([{namespace: null, name: owner.toolName, description: 'Final route', parameters: {type: 'object'}}], owner)));}
test('canonical_done_name_selects_only_the_final_registered_handler_and_receipt', async () => {
  const f = setup([correctedRoute('write', '{"value":"done"}', null), answer()]), read = new RouteOwner('read', f.sink), write = new RouteOwner('write', f.sink), tools = routes(read, write);
  await runner(f, tools).run(uuid(2), {...f.request, tools: tools.definitions()});
  assert.equal(read.validated, 0n); assert.equal(read.effects, 0n); assert.equal(read.receipts, 0n); assert.equal(write.validated, 1n); assert.equal(write.effects, 1n); assert.equal(write.receipts, 1n);
  assert.equal(f.transport.requests.length, 2); assert.ok(f.transport.requests[1]?.messages.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.name === 'write' && message.item.normalized.callId === 'canonical-call'));
});
test('canonical_unknown_name_or_namespace_cannot_reuse_the_draft_route', async () => {
  for (const [name, namespace] of [['unknown', null], ['write', 'foreign::'], ['write', '']] as const) {
    const f = setup([correctedRoute(name, '{', namespace), answer()]), read = new RouteOwner('read', f.sink), write = new RouteOwner('write', f.sink), tools = routes(read, write);
    await runner(f, tools).run(uuid(2), {...f.request, tools: tools.definitions()});
    for (const owner of [read, write]) {assert.equal(owner.validated, 0n); assert.equal(owner.effects, 0n); assert.equal(owner.receipts, 0n);}
    assert.equal(f.transport.requests.length, 2); const messages = f.transport.requests[1]?.messages ?? [];
    assert.ok(messages.some(message => message.kind === 'toolResult' && message.callId === 'canonical-call' && message.isError && message.content.includes('unsupported_tool') && !message.content.includes('invalid_tool_arguments')));
    assert.ok(messages.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.name === name && message.item.normalized.namespace === namespace && message.item.normalized.rawArgumentsJson === '{'));
  }
});
test('canonical_changed_name_still_obeys_its_final_schema_and_authorization', async () => {
  for (const [raw, denied] of [['{"value":"wrong"}', false], ['{"deny":true}', true]] as const) {
    const f = setup([correctedRoute('write', raw, null), answer()]), read = new RouteOwner('read', f.sink), write = new RouteOwner('write', f.sink), tools = routes(read, write);
    const operation = runner(f, tools).run(uuid(2), {...f.request, tools: tools.definitions()}); if (denied) await assert.rejects(operation, errorCode('ToolRejectionDiagnostic')); else await operation;
    assert.equal(read.validated, 0n); assert.equal(read.effects, 0n); assert.equal(read.receipts, 0n); assert.equal(write.validated, 1n); assert.equal(write.effects, 0n); assert.equal(write.receipts, 0n);
    assert.equal(f.transport.requests.length, denied ? 1 : 2); const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, denied ? 'failed' : 'completed');
    assert.ok([...turn?.items.values() ?? []].some(item => item.kind.type === 'toolCall' && item.kind.name === 'write' && item.text === raw));
  }
});
