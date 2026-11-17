// Original runner/tools/queue_tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {createHash} from 'node:crypto';
import {ToolExecutor, RunError, type ToolOutput} from '@research-assistant/agent-core/runner';
import {ModelError, type ToolCall} from '@research-assistant/agent-core/model';
import {ToolQueue, PendingModelRead, type CompletedTool} from '../../../../src/runner/tools/queue.mts';
import type {PreparedTool} from '../../../../src/runner/tools.mts';
import * as feedback from '../../../../src/runner/tool-feedback.mts';
import {errorCode} from '../fixture.mts';
function callId(id: string): string {
  const namespace = Buffer.from('6ba7b8129dad11d180b400c04fd430c8', 'hex'), bytes = createHash('sha1').update(namespace).update(id, 'utf8').digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 15) | 80; bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = bytes.toString('hex'); return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
function prepared(id: string): PreparedTool {return {intent: {callId: id, namespace: null, name: 'read', rawArgumentsJson: '{}'},
  call: {namespace: null, rawArgumentsJson: '{}', callId: id, name: 'read', arguments: {}}, call_id: callId(id), feedback: null, failure: null, index: 0n, parallel: true};}
function pendingRead(): PendingModelRead {return new PendingModelRead(new Promise(() => {}));}
async function take(queue: ToolQueue): Promise<CompletedTool> {const value = await queue.nextResult(); assert.notEqual(value, null); if (value === null) throw new Error('tool result'); return value;}
function output(value: CompletedTool): ToolOutput {if (!value.result.ok) throw value.result.error; return value.result.value.output;}
class Executor extends ToolExecutor {
  readonly started: string[] = [];
  constructor(readonly first: Promise<void>, readonly canceled: boolean) {super();}
  validate(): void {}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    this.started.push(call.callId); await this.first;
    if (this.canceled) throw RunError.fromModel(new ModelError('Canceled')); throw new RunError('ToolOutcomeUnknown');
  }
}
async function readyTerminalOwner(canceled: boolean): Promise<void> {
  const first = Promise.withResolvers<void>(), tools = new Executor(first.promise, canceled), queue = new ToolQueue(tools);
  queue.admit(prepared('first')); await queue.poll(); assert.deepEqual(tools.started, ['first']); queue.admit(prepared('second')); first.resolve();
  await assert.rejects(queue.next(pendingRead()), error => error instanceof RunError && (canceled ? error.code === 'Model' && error.modelError?.code === 'Canceled' : error.code === 'ToolOutcomeUnknown'));
  assert.deepEqual(tools.started, ['first']); if (canceled) queue.abortWaiting();
  const result = await take(queue); if (canceled) assert.ok(result.result.ok && result.result.value.canceled); else {assert.ok(!result.result.ok && result.result.error.code === 'ToolOutcomeUnknown'); queue.abortWaiting();}
  queue.releaseResult(); const second = await take(queue); assert.equal(output(second).is_error, true); assert.ok(output(second).content.includes('tool_not_started')); queue.releaseResult();
  assert.equal(await queue.nextResult(), null); assert.deepEqual(tools.started, ['first']);
}
test('unknown_ready_owner_is_observed_before_dispatching_new_parallel_work', async () => {await readyTerminalOwner(false);});
test('canceled_ready_owner_is_observed_before_dispatching_new_parallel_work', async () => {await readyTerminalOwner(true);});
test('fatal_later_owner_stops_dispatch_even_while_an_earlier_owner_is_pending', async () => {
  class FatalLater extends ToolExecutor {
    readonly started: string[] = [];
    constructor(readonly first: Promise<void>, readonly second: Promise<void>) {super();}
    validate(): void {}
    async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
      this.started.push(call.callId); if (call.callId === 'first') await this.first; else if (call.callId === 'second') await this.second;
      if (call.callId === 'second') throw new RunError('Budget'); return {content: 'ok', is_error: false};
    }
  }
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>(), tools = new FatalLater(first.promise, second.promise), queue = new ToolQueue(tools);
  queue.admit(prepared('first')); queue.admit(prepared('second')); await queue.poll(); queue.admit(prepared('third')); second.resolve();
  await assert.rejects(queue.next(pendingRead()), errorCode('Budget')); assert.deepEqual(tools.started, ['first', 'second']); queue.abortWaiting(); first.resolve();
  assert.equal((await take(queue)).result.ok, true); queue.releaseResult(); const failed = await take(queue); assert.ok(!failed.result.ok && failed.result.error.code === 'Budget'); queue.releaseResult();
  assert.ok(output(await take(queue)).content.includes('tool_not_started')); queue.releaseResult(); assert.equal(await queue.nextResult(), null);
});
test('fatal_validation_feedback_stops_later_dispatch', async () => {
  const first = Promise.withResolvers<void>(), tools = new Executor(first.promise, false), queue = new ToolQueue(tools), rejected = prepared('first');
  rejected.failure = new RunError('Budget'); rejected.feedback = feedback.notStarted(); queue.admit(rejected); await queue.poll(); queue.admit(prepared('second'));
  await assert.rejects(queue.next(pendingRead()), errorCode('Budget')); assert.deepEqual(tools.started, []); queue.abortWaiting();
  assert.notEqual((await take(queue)).prepared.failure, null); queue.releaseResult(); assert.ok(output(await take(queue)).content.includes('tool_not_started')); queue.releaseResult(); assert.equal(await queue.nextResult(), null);
});
async function readyErrors(secondError: RunError): Promise<RunError> {
  class Errors extends ToolExecutor {
    constructor(readonly first: Promise<void>, readonly second: Promise<void>) {super();}
    validate(): void {} async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
      const first = call.callId === 'first'; await (first ? this.first : this.second); throw first ? new RunError('Budget') : secondError;
    }
  }
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>(), queue = new ToolQueue(new Errors(first.promise, second.promise));
  queue.admit(prepared('first')); queue.admit(prepared('second')); await queue.poll(); first.resolve(); second.resolve(); await queue.poll();
  try {await queue.next(pendingRead());} catch (error) {if (error instanceof RunError) return error; throw error;} throw new Error('expected fatal result');
}
test('persistence_failure_takes_precedence_over_an_earlier_fatal_result', async () => {assert.equal((await readyErrors(new RunError('EventSink'))).code, 'EventSink');});
test('equal_priority_fatal_results_keep_original_call_order', async () => {assert.equal((await readyErrors(RunError.fromModel(new ModelError('Unavailable')))).code, 'Budget');});
test('fatal_result_does_not_start_an_admitted_but_unpolled_parallel_future', async () => {
  class Immediate extends ToolExecutor {readonly started: string[] = []; validate(): void {} async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.started.push(call.callId); throw new RunError('Budget');}}
  const tools = new Immediate(), queue = new ToolQueue(tools); queue.admit(prepared('first')); queue.admit(prepared('second'));
  await assert.rejects(queue.next(pendingRead()), errorCode('Budget')); assert.deepEqual(tools.started, ['first']); queue.abortWaiting();
  const first = await take(queue); assert.ok(!first.result.ok && first.result.error.code === 'Budget'); queue.releaseResult(); assert.ok(output(await take(queue)).content.includes('tool_not_started')); queue.releaseResult();
  assert.equal(await queue.nextResult(), null); assert.deepEqual(tools.started, ['first']);
});
test('fatal_stop_preserves_already_prepared_feedback_without_executing_it', async () => {
  class Immediate extends ToolExecutor {validate(): void {} async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {assert.equal(call.callId, 'first'); throw new RunError('Budget');}}
  for (const admittedBeforePoll of [true, false]) {
    const queue = new ToolQueue(new Immediate()); queue.admit(prepared('first')); if (!admittedBeforePoll) await queue.poll();
    const rejected = prepared('second'); rejected.feedback = feedback.invalidArguments('Invalid field.'); queue.admit(rejected);
    await assert.rejects(queue.next(pendingRead()), errorCode('Budget')); queue.abortWaiting(); const first = await take(queue); assert.ok(!first.result.ok && first.result.error.code === 'Budget'); queue.releaseResult();
    assert.ok(output(await take(queue)).content.includes('invalid_tool_arguments')); queue.releaseResult(); assert.equal(await queue.nextResult(), null);
  }
});
