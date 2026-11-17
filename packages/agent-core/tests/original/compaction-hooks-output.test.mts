// Original compaction_hooks.rs inline and compaction_hooks/output/tests.rs assertions, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {CompactionHooks, CompactionHookOutcome, CompactionHookResult, type CompactionHookStage} from '../../src/context/compaction-hooks.mts';
import {hookRequest} from './compaction-hooks-fixture.mts';
const parse = (stage: CompactionHookStage, output: string) => CompactionHookResult.fromProcessOutput(stage, 0, output, 4096n);
test('only_successful_continue_false_stops_compaction', () => {
  const parse = CompactionHookOutcome.fromProcessOutput;
  assert.equal(parse(0, '{"continue":false}'), 'stop'); assert.equal(parse(0, '{"decision":"block"}'), 'continue');
  assert.equal(parse(1, '{"continue":false}'), 'failed'); assert.equal(parse(null, ''), 'failed'); assert.equal(parse(0, '{invalid output}'), 'failed');
  assert.equal(parse(0, 'plain output'), 'continue'); assert.equal(parse(0, ''), 'continue');
});
test('session_start_stop_preserves_context_for_later_turns', () => {
  const result = parse('sessionStartCompact', JSON.stringify({continue: false, stopReason: 'pause', systemMessage: 'diagnostic', hookSpecificOutput: {hookEventName: 'SessionStart', additionalContext: '  exact context\n'}}));
  assert.equal(result.outcome, 'stop'); assert.deepEqual(result.additional_contexts, ['  exact context\n']);
});
test('plain_stdout_is_context_only_at_session_start', () => {
  const result = parse('sessionStartCompact', '  研究规则\n '); assert.equal(result.outcome, 'continue'); assert.deepEqual(result.additional_contexts, ['研究规则']);
  for (const stage of ['preCompact', 'postCompact'] as const) {
    assert.deepEqual(parse(stage, 'plain stdout').additional_contexts, []);
    const result = parse(stage, '{"continue":false,"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"not context here"}}');
    assert.equal(result.outcome, 'stop'); assert.deepEqual(result.additional_contexts, []);
  }
});
test('malformed_or_wrong_stage_structured_output_cannot_become_context', () => {
  for (const output of ['{invalid}', '[]', '{"continue":"false"}', '{"continue":null}', '[null,null,null,null,null]',
    '{"hookSpecificOutput":{"additionalContext":"missing event"}}', '{"hookSpecificOutput":{"hookEventName":"PostCompact","additionalContext":"wrong event"}}',
    '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":1}}']) {
    const result = parse('sessionStartCompact', output); assert.equal(result.outcome, 'failed', output); assert.deepEqual(result.additional_contexts, []);
  }
});
test('errors_and_byte_limits_discard_context_without_truncating', () => {
  for (const code of [null, 1]) {const result = CompactionHookResult.fromProcessOutput('sessionStartCompact', code, 'context', 4096n); assert.equal(result.outcome, 'failed'); assert.deepEqual(result.additional_contexts, []);}
  const text = '研究', bytes = BigInt(new TextEncoder().encode(text).length);
  assert.deepEqual(CompactionHookResult.fromProcessOutput('sessionStartCompact', 0, text, bytes).additional_contexts, [text]);
  const rejected = CompactionHookResult.fromProcessOutput('sessionStartCompact', 0, text, bytes - 1n); assert.equal(rejected.outcome, 'failed'); assert.deepEqual(rejected.additional_contexts, []);
});
test('empty_or_diagnostic_output_does_not_inject_context', () => {
  for (const output of ['', ' \n', '{}', '{"systemMessage":"warning","suppressOutput":true}']) {const result = parse('sessionStartCompact', output); assert.equal(result.outcome, 'continue'); assert.deepEqual(result.additional_contexts, []);}
});
test('default_context_port_preserves_legacy_host_outcome', async () => {
  class LegacyHost extends CompactionHooks {notify(): void {} async run() {return 'stop' as const;}}
  const result = await new LegacyHost().runWithContext({...hookRequest('sessionStartCompact'), model: {providerId: 'fixture', modelId: 'model', revision: null}});
  assert.deepEqual(result, CompactionHookResult.withoutContext('stop'));
});
