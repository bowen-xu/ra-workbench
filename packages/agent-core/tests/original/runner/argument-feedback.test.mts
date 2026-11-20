import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original tests/runner/argument_feedback.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {reconstructHistory, validateModelRequest, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import {ToolExecutor, RunError, type ToolOutput} from '@research-assistant/agent-core/runner';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {setup, runner, Sink, uuid, begin, call, answer, errorCode} from './fixture.mts';
class ArgumentTools extends ToolExecutor {
  executions = 0n; receipts = 0n;
  validate(call: ToolCall): void {
    const args = call.arguments;
    if (!isOriginalJsonObject(args)) throw new RunError('ToolArguments', 'This read tool requires an object.');
    if (args.deny === true) throw new RunError('ToolRejected');
    if (args.maxChars === 13500n || args.maxChars === 13500) throw new RunError('ToolArguments', 'maxChars must be 1–8000; use nextChar for the next page.');
  }
  async authorizeAndExecute(): Promise<ToolOutput> {this.executions++; return {content: 'body', is_error: false};}
  override async resultCommitted(): Promise<void> {this.receipts++;}
}
class ObservedTools extends ToolExecutor {
  readonly calls: string[] = []; readonly receipts: string[] = [];
  constructor(readonly base: ArgumentTools, readonly sink: Sink) {super();}
  validate(call: ToolCall): void {
    assert.ok([...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.accepted && item.completed && item.kind.type === 'toolCall' && item.kind.providerCallId === call.callId)); this.base.validate(call);
  }
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.calls.push(call.callId); return this.base.authorizeAndExecute();}
  override async resultCommitted(call: ToolCall): Promise<void> {this.receipts.push(call.callId); await this.base.resultCommitted();}
}
function response(calls: readonly (readonly [string, string])[]): ModelStreamEvent[] {return [begin(), ...calls.flatMap(([id, argumentsJson]) => call(id, argumentsJson)), {kind: 'completed', reason: 'toolCalls', endTurn: null}];}
test('raw_parameter_errors_are_accepted_then_paired_before_the_model_corrects_them', async () => {
  for (const raw of ['{', '', '[1]', 'null', '7', '"text"']) {
    const f = setup([response([['prior', '{}'], ['bad', raw]]), response([['corrected', '{}']]), answer()]), base = new ArgumentTools(), tools = new ObservedTools(base, f.sink);
    const result = await runner(f, tools).run(uuid(2), f.request); assert.equal(base.executions, 2n); assert.equal(base.receipts, 2n); assert.deepEqual(tools.calls, ['prior', 'corrected']); assert.deepEqual(tools.receipts, ['prior', 'corrected']);
    assert.equal(f.transport.requests.length, 3); const messages = f.transport.requests[1]?.messages ?? [];
    assert.ok(messages.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.rawArgumentsJson === raw));
    assert.ok(messages.some(message => message.kind === 'toolResult' && message.callId === 'bad' && message.isError && message.content.includes('invalid_tool_arguments')));
    for (const request of f.transport.requests) validateModelRequest(request, f.transport.capabilities());
    assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolCall' && item.accepted && item.text === raw));
    assert.ok(reconstructHistory(f.sink.projection).some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall' && message.item.normalized.rawArgumentsJson === raw)); assert.ok(result.messages.length > 4);
  }
});
test('an_array_capable_target_can_execute_valid_non_object_json', async () => {
  class ArrayTools extends ToolExecutor {
    executions = 0n;
    validate(call: ToolCall): void {if (!Array.isArray(call.arguments)) throw new RunError('ToolArguments', 'Provide an array.');}
    async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.validate(call); this.executions++; return {content: 'array accepted', is_error: false};}
  }
  const f = setup([response([['array', '[1]']]), answer()]), tools = new ArrayTools();
  await runner(f, tools).run(uuid(2), {...f.request, tools: f.request.tools.map(definition => ({...definition, parameters: {type: 'array', items: {type: 'integer'}}}))});
  assert.equal(tools.executions, 1n); const result = f.transport.requests[1]?.messages[2]; assert.equal(result?.kind, 'toolResult'); if (result?.kind === 'toolResult') {assert.equal(result.isError, false); assert.equal(result.content, 'array accepted');}
});
test('invalid_arguments_are_durable_feedback_then_corrected_without_executing_invalid_call', async () => {
  const f = setup([response([['oversize', '{"maxChars":13500}']]), response([['corrected', '{"maxChars":8000}']]), answer()]), tools = new ArgumentTools();
  const result = await runner(f, tools).run(uuid(2), f.request); assert.equal(tools.executions, 1n); assert.equal(tools.receipts, 1n);
  assert.ok(result.messages.some(message => message.kind === 'toolResult' && message.callId === 'oversize' && message.isError && message.content.includes('8000') && message.content.includes('nextChar')));
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'completed'); assert.ok([...turn?.items.values() ?? []].some(item => item.text === 'answer' && item.completed));
});
test('fatal_later_validation_retains_accepted_calls_and_feedback', async () => {
  const f = setup([response([['valid', '{}'], ['oversize', '{"maxChars":13500}'], ['denied', '{"deny":true}']])]), tools = new ArgumentTools();
  await assert.rejects(runner(f, tools).run(uuid(2), f.request), errorCode('ToolRejectionDiagnostic')); assert.equal(tools.executions, 1n); assert.equal(tools.receipts, 1n);
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'failed'); assert.equal(turn?.failure?.[1], 'toolRound');
  const error = turn?.failure?.[0]; if (error === undefined) throw new Error('failure'); assert.ok(error.startsWith('tool request rejected: '));
  const diagnostic = decodeJsonValue(new TextEncoder().encode(error.slice('tool request rejected: '.length)));
  if (!isOriginalJsonObject(diagnostic)) throw new Error('diagnostic');
  assert.equal(diagnostic.code, 'executor_validation_rejected'); assert.equal(diagnostic.providerCallId, 'denied'); assert.equal(diagnostic.batchIndex, 2n); assert.equal(diagnostic.batchSize, undefined, 'later items are not known at item.done'); assert.equal(diagnostic.advertised, true); assert.equal(error.includes('deny'), false);
  const denied = [...turn?.items.values() ?? []].find(item => item.kind.type === 'toolCall' && item.kind.providerCallId === 'denied'); assert.ok(denied?.accepted && denied.completed);
  if (denied?.kind.type !== 'toolCall') throw new Error('denied call'); const id = denied.kind.callId;
  assert.ok([...turn?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.kind.callId === id && item.kind.isError === true && item.completed && item.text.includes('tool_not_started')));
  assert.doesNotThrow(() => reconstructHistory(f.sink.projection), 'rejected unstarted work has an explicit result');
});
test('duplicate_call_keeps_a_durable_diagnostic_without_starting_the_batch', async () => {
  const f = setup([response([['reused', '{}']]), response([['reused', '{"privateBody":"never copy this"}']])]), tools = new ArgumentTools();
  let message = ''; try {await runner(f, tools).run(uuid(2), f.request); assert.fail('reused call must fail');} catch (error) {if (!(error instanceof Error)) throw error; message = error.message;}
  assert.ok(message.includes('duplicate_call_id')); assert.ok(message.includes('reused')); assert.equal(message.includes('privateBody'), false); assert.equal(message.includes('never copy this'), false);
  assert.equal(tools.executions, 1n); assert.equal(f.sink.projection.turn(uuid(2))?.failure?.[0], message);
});
test('repeated_argument_errors_stop_at_the_existing_budget_with_a_durable_reason', async () => {
  const f = setup([response([['first', '{"maxChars":13500}']]), response([['second', '{"maxChars":13500}']]), response([['third', '{"maxChars":13500}']])]), tools = new ArgumentTools();
  await assert.rejects(runner(f, tools).run(uuid(2), f.request), errorCode('Budget')); assert.equal(tools.executions, 0n); assert.deepEqual(f.sink.projection.turn(uuid(2))?.failure, ['run budget exhausted', 'admission']);
});
