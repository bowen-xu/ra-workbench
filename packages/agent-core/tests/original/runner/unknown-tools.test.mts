// Original tests/runner/unknown_tools.rs assertions, Workbench c54f796.
// Codex registry/router/parallel e363b08c: routing absence is feedback; authorization stays fatal.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, ToolNameResolution, RunError, type ToolOutput} from '@research-assistant/agent-core/runner';
import {reconstructHistory, validateModelRequest, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import {ToolRegistration, ToolRegistry} from '@research-assistant/agent-core/tool-registry';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {setup, runner, uuid, begin, answer, errorCode} from './fixture.mts';
class GuardedTools extends ToolExecutor {
  readonly validated: string[] = []; readonly executed: string[] = []; readonly receipted: string[] = [];
  override resolveQualifiedName(namespace: string | null, name: string): ToolNameResolution {return name === 'read' && (namespace === null || namespace === 'registered') ? 'registered' : 'notFound';}
  validate(call: ToolCall): void {
    this.validated.push(call.callId); const args = call.arguments; if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
      if (args.deny === true) throw new RunError('ToolRejected'); if (args.disappeared === true) throw new RunError('ToolNotFound');
    }
  }
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    const args = call.arguments; if (args !== null && typeof args === 'object' && !Array.isArray(args) && args.goneAtDispatch === true) throw new RunError('ToolNotFound');
    this.executed.push(call.callId); return {content: 'authorized evidence', is_error: false};
  }
  override async resultCommitted(call: ToolCall): Promise<void> {this.receipted.push(call.callId);}
}
const registry = (owner: GuardedTools): ToolRegistry => ToolRegistry.fromRegistrations([ToolRegistration.new([{namespace: null, name: 'read', description: 'Read', parameters: {type: 'object'}}], owner)]);
function response(calls: readonly (readonly [string, string, string])[]): ModelStreamEvent[] {return [begin(), ...calls.flatMap(([id, name, delta]) => [
  {kind: 'toolCallStarted', callId: id, name} as const, {kind: 'toolArgumentsDelta', callId: id, delta} as const, {kind: 'toolCallCompleted', callId: id} as const]), {kind: 'completed', reason: 'toolCalls', endTurn: null}];}
function done(id: string, namespace: string | null, raw = '{}'): ModelStreamEvent {return {kind: 'outputItemDone', item: {canonicalItemId: null, native: null,
  normalized: {type: 'toolCall', callId: id, name: 'read', rawArgumentsJson: raw, namespace}}};}
test('unknown_malformed_name_is_feedback_before_parse_then_correction_executes_once', async () => {
  const f = setup([response([['prior', 'read', '{}'], ['missing', 'does_not_exist', '{']]), response([['corrected', 'read', '{}']]), answer()]), owner = new GuardedTools(), tools = registry(owner);
  assert.equal(owner.resolveName('anything'), 'unspecified'); assert.equal(tools.resolveName('read'), 'registered'); assert.equal(tools.resolveName('does_not_exist'), 'notFound');
  await runner(f, tools).run(uuid(2), {...f.request, tools: []}); assert.deepEqual(owner.validated, ['prior', 'corrected']); assert.deepEqual(owner.executed, ['prior', 'corrected']); assert.deepEqual(owner.receipted, ['prior', 'corrected']); assert.equal(f.transport.requests.length, 3);
  const sent = f.transport.requests[1]?.messages ?? []; assert.ok(sent.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.name === 'does_not_exist' && message.item.normalized.rawArgumentsJson === '{'));
  assert.ok(sent.some(message => message.kind === 'toolResult' && message.callId === 'missing' && message.isError && message.content.includes('unsupported_tool') && !message.content.includes('invalid_tool_arguments')));
  for (const request of f.transport.requests) validateModelRequest(request, f.transport.capabilities()); assert.ok(reconstructHistory(f.sink.projection).some(message => message.kind === 'toolResult' && message.isError && message.content.includes('unsupported_tool')));
});
test('selected_handler_authorization_is_fatal_and_never_becomes_unknown_routing', async () => {
  const f = setup([response([['denied', 'read', '{"deny":true}']])]), owner = new GuardedTools(); await assert.rejects(runner(f, registry(owner)).run(uuid(2), f.request), errorCode('ToolRejectionDiagnostic'));
  assert.deepEqual(owner.validated, ['denied']); assert.deepEqual(owner.executed, []); assert.deepEqual(owner.receipted, []); assert.equal(f.transport.requests.length, 1);
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'failed'); assert.equal(turn?.failure?.[1], 'toolRound');
});
test('explicit_route_disappearance_during_validation_is_recoverable_without_execution', async () => {
  const f = setup([response([['gone', 'read', '{"disappeared":true}']]), answer()]), owner = new GuardedTools(); await runner(f, registry(owner)).run(uuid(2), f.request);
  assert.deepEqual(owner.executed, []); assert.deepEqual(owner.receipted, []); assert.ok(f.transport.requests[1]?.messages.some(message => message.kind === 'toolResult' && message.isError && message.content.includes('unsupported_tool')));
});
test('route_disappearance_before_dispatch_has_feedback_and_no_effect_receipt', async () => {
  const f = setup([response([['gone', 'read', '{"goneAtDispatch":true}']]), answer()]), owner = new GuardedTools(); await runner(f, registry(owner)).run(uuid(2), f.request);
  assert.deepEqual(owner.executed, []); assert.deepEqual(owner.receipted, []); assert.ok(f.transport.requests[1]?.messages.some(message => message.kind === 'toolResult' && message.isError && message.content.includes('unsupported_tool')));
});
test('foreign_and_empty_namespaces_never_resolve_a_registered_bare_name_then_correct', async () => {
  for (const namespace of ['foreign::', '']) {
    const output = response([['prior', 'read', '{}']]); output.pop(); output.push(done('foreign', namespace, '{'), {kind: 'completed', reason: 'toolCalls', endTurn: null});
    const f = setup([output, response([['corrected', 'read', '{}']]), answer()]), owner = new GuardedTools(); await runner(f, registry(owner)).run(uuid(2), f.request);
    assert.deepEqual(owner.validated, ['prior', 'corrected']); assert.deepEqual(owner.executed, ['prior', 'corrected']); assert.deepEqual(owner.receipted, ['prior', 'corrected']);
    assert.ok(f.transport.requests[1]?.messages.some(message => message.kind === 'toolResult' && message.callId === 'foreign' && message.isError && message.content.includes('unsupported_tool') && !message.content.includes('invalid_tool_arguments')));
    assert.ok(reconstructHistory(f.sink.projection).some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.namespace === namespace && message.item.normalized.rawArgumentsJson === '{'));
  }
});
class NoNamespaceRoute extends ToolExecutor {
  override resolveName(): ToolNameResolution {assert.fail('namespace must be checked before flat lookup');} validate(): void {assert.fail('no validation');}
  async authorizeAndExecute(): Promise<ToolOutput> {assert.fail('no execution');} override async resultCommitted(): Promise<void> {assert.fail('no receipt');}
}
test('namespace_rejection_precedes_lookup_and_json_parse_without_an_execution_receipt', async () => {
  const f = setup([[begin(), done('foreign', '', '{'), {kind: 'completed', reason: 'toolCalls', endTurn: null}], answer()]);
  await runner(f, new NoNamespaceRoute()).run(uuid(2), f.request); assert.doesNotThrow(() => reconstructHistory(f.sink.projection));
});
test('registered_namespace_routes_the_done_intent_to_its_own_handler', async () => {
  const f = setup([[begin(), done('plain', null), done('qualified', 'registered'), done('foreign', 'foreign'), {kind: 'completed', reason: 'toolCalls', endTurn: null}], answer()]), plain = new GuardedTools(), qualified = new GuardedTools();
  const definition = (namespace: string | null) => ({namespace, name: 'read', description: 'Read', parameters: {type: 'object'}});
  const tools = ToolRegistry.fromRegistrations([ToolRegistration.new([definition(null)], plain), ToolRegistration.new([definition('registered')], qualified)]);
  await runner(f, tools).run(uuid(2), {...f.request, tools: []}); assert.deepEqual(plain.executed, ['plain']); assert.deepEqual(qualified.executed, ['qualified']); assert.deepEqual(plain.receipted, ['plain']); assert.deepEqual(qualified.receipted, ['qualified']);
  const history = reconstructHistory(f.sink.projection); assert.ok(f.transport.requests[1]?.messages.some(message => message.kind === 'toolResult' && message.callId === 'foreign' && message.isError));
  assert.ok(history.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.name === 'read' && message.item.normalized.namespace === 'registered'));
});
test('fatal_qualified_rejection_reports_only_the_exact_advertised_tool', async () => {
  const f = setup([[begin(), done('denied', 'registered', '{"deny":true}'), {kind: 'completed', reason: 'toolCalls', endTurn: null}]]), owner = new GuardedTools();
  const tools = ToolRegistry.fromRegistrations([ToolRegistration.new([{namespace: 'registered', name: 'read', description: 'Read', parameters: {type: 'object'}}], owner)]);
  let error: RunError | undefined; try {await runner(f, tools).run(uuid(2), {...f.request, tools: f.request.tools.map(definition => ({...definition, namespace: 'foreign'}))}); assert.fail('expected validation diagnostic');} catch (cause) {if (!(cause instanceof RunError)) throw cause; error = cause;}
  assert.equal(error.code, 'ToolRejectionDiagnostic'); if (error.detail === undefined) throw new Error('diagnostic'); const diagnostic = decodeJsonValue(new TextEncoder().encode(error.detail));
  if (diagnostic === null || typeof diagnostic !== 'object' || Array.isArray(diagnostic)) throw new Error('object diagnostic'); assert.equal(diagnostic.advertised, false); assert.equal(diagnostic.toolNamespace, 'registered'); assert.equal(diagnostic.providerCallId, 'denied'); assert.equal(error.detail.includes('"deny"'), false); assert.deepEqual(owner.executed, []);
});
