// Original runner/stop_output/tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {StopHandlerOutput, aggregateStopOutputs, type StopEvent} from '../../src/runner/stop-output.mts';
const parse = (event: StopEvent, code: number | null, stdout: string, stderr: string) => StopHandlerOutput.fromProcessOutput(event, code, stdout, stderr);
test('stop_and_subagent_stop_decode_block_reason_and_universal_fields', () => {
  for (const event of ['stop', 'subagentStop'] as const) {
    const output = parse(event, 0, '{"decision":"block","reason":"  retry with tests \\n", "systemMessage":"notice", "suppressOutput":true}', 'ignored');
    assert.deepEqual(output.status, {kind: 'blocked', feedback: 'retry with tests'}); assert.equal(output.system_message, 'notice');
    assert.deepEqual(parse(event, 0, '  ', 'ignored').status, {kind: 'completed'}); assert.deepEqual(parse(event, 0, '{}', 'ignored').status, {kind: 'completed'});
  }
});
test('stop_overrides_block_and_retains_reason_even_when_block_reason_is_blank', () => {
  assert.deepEqual(parse('stop', 0, '{"continue":false,"stopReason":"done","decision":"block","reason":" "}', '').status, {kind: 'stopped', reason: 'done'});
});
test('invalid_output_and_empty_feedback_fail_without_continuation', () => {
  for (const event of ['stop', 'subagentStop'] as const) {
    for (const stdout of ['not json', '[]', '{"decision":"allow"}', '{"decision":"block"}', '{"decision":"block","reason":"  "}', '{"continue":null}', '{"unknown":true}']) assert.equal(parse(event, 0, stdout, '').status.kind, 'failed', `${event}: ${stdout}`);
    assert.equal(parse(event, 2, 'ignored', ' \n').status.kind, 'failed'); assert.equal(parse(event, 1, '{"decision":"block","reason":"ignore"}', 'ignored').status.kind, 'failed'); assert.equal(parse(event, null, '', '').status.kind, 'failed');
  }
});
test('exit_two_uses_only_trimmed_stderr_as_feedback', () => {assert.deepEqual(parse('stop', 2, '{"continue":false}', '  retry now \n').status, {kind: 'blocked', feedback: 'retry now'});});
test('aggregate_preserves_declaration_order_and_stop_overrides_all_blocks', () => {
  const first = parse('stop', 0, '{"decision":"block","reason":"first"}', ''), second = parse('stop', 2, '', 'second'), failed = parse('stop', 3, '', '');
  const aggregate = aggregateStopOutputs([['run-1', first], ['run-2', failed], ['run-3', second]]);
  assert.deepEqual(aggregate.fragments, [{hook_run_id: 'run-1', text: 'first'}, {hook_run_id: 'run-3', text: 'second'}]); assert.equal(aggregate.stopped, false);
  const stopped = parse('stop', 0, '{"continue":false,"stopReason":"done"}', '');
  const result = aggregateStopOutputs([['run-1', first], ['run-2', stopped], ['run-3', second]]);
  assert.equal(result.stopped, true); assert.equal(result.stop_reason, 'done'); assert.deepEqual(result.fragments, []);
});
