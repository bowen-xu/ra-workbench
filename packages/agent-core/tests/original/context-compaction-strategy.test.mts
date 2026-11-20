import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Full original context/compaction_strategy_tests.rs, c54f796. Source transfer only, not an executed gate.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CompactionFailure, CompactionStrategy, compactionLimits, drainSteerAfterCompaction, prepareCompaction,
  shouldCompact, validateCompactionOutput} from '../../src/context/compaction-strategy.mts';
import type {CompactionBinding, CompactionBudget, CompactionCandidate, CompactionKind, CompactionOutput, CompactionRequest} from '../../src/context/compaction-strategy.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ModelError} from '../../src/model/types.mts';
import {TokenBudgetResetStrategy} from '../../src/context/token-budget/reset.mts';
import {uuid} from './projection-fixture.mts';
const opaque = (): JsonValue => ({type: 'compaction', id: 'cmp_fixture', encrypted_content: 'opaque', provider_metadata: {version: 2n}});
const object = (value: JsonValue): {[key: string]: JsonValue} | null => isOriginalJsonObject(value) ? value : null;
class Strategy extends CompactionStrategy {
  current: CompactionBinding; result: CompactionCandidate | CompactionFailure | null; calls = 0;
  constructor(request: CompactionRequest, output: CompactionOutput) {
    super(); this.current = structuredClone(request.binding); this.result = {binding: structuredClone(request.binding),
      credential_scope_id: request.binding.kind !== 'text_summary' ? uuid(5) : null, output,
      usage: {inputTokens: null, outputTokens: null}, response_id: null};
  }
  binding(): CompactionBinding {return structuredClone(this.current);}
  validateOutput(output: CompactionOutput): void {
    const isItem = (item: JsonValue): boolean => object(item)?.type === 'compaction' && typeof object(item)?.encrypted_content === 'string';
    const valid = output.kind === 'text_summary' ? output.value.trim() !== '' : output.kind === 'remote_opaque' ? isItem(output.value)
      : output.kind === 'remote_window' && output.value.filter(isItem).length === 1 && output.value.filter(item => object(item)?.type === 'compaction').length === 1;
    if (!valid) throw new CompactionFailure('InvalidOutput');
  }
  async compact(request: CompactionRequest): Promise<CompactionCandidate> {
    this.calls++; assert.equal(request.source.messages.length, 1); const result = this.result; this.result = null;
    assert.notEqual(result, null); if (result instanceof CompactionFailure) throw result; return result!;
  }
}
function request(kind: CompactionKind): CompactionRequest {
  const model = {providerId: 'fixture', modelId: 'model', revision: 'v1'};
  return {operation_id: uuid(1), conversation_id: uuid(2), turn_id: uuid(3), history_revision: 7n, phase: 'mid_turn',
    binding: {model, strategy_id: 'fixture.strategy', state_schema: 1, kind}, source: {capturedHistory: null, requestId: uuid(4), model,
      messages: [{kind: 'user', content: [{kind: 'text', text: 'evidence'}], sourceItemId: null}], tools: [], maxOutputTokens: 100,
      parallelToolCalls: false, reasoningEffort: null}, max_result_bytes: 1024n};
}
const rejects = async (code: CompactionFailure['code'], action: Promise<unknown>): Promise<void> => {
  await assert.rejects(action, error => error instanceof CompactionFailure && error.code === code);
};
test('default_read_compatibility_never_infers_portability', () => {
  for (const kind of ['text_summary', 'remote_opaque', 'remote_window'] as const) {
    const r = request(kind), s = new Strategy(r, {kind: 'text_summary', value: 'unused'}); assert.ok(s.acceptsBinding(r.binding));
    for (const model of [{...r.binding.model, revision: 'v2'}, {...r.binding.model, providerId: 'other'}, {...r.binding.model, modelId: 'other'}]) {
      assert.equal(s.acceptsBinding({...r.binding, model}), false);
    }
  }
});
test('candidates_require_the_account_contract_of_the_selected_strategy', async () => {
  for (const kind of ['remote_opaque', 'remote_window', 'text_summary'] as const) {
    const scopes = kind === 'text_summary' ? [uuid(5)] : [null, uuid(0)];
    for (const scope of scopes) {
      const r = request(kind), output: CompactionOutput = kind === 'text_summary' ? {kind, value: 'summary'} : kind === 'remote_window' ? {kind, value: [opaque()]} : {kind, value: opaque()};
      const s = new Strategy(r, output); assert.ok(s.result !== null && !(s.result instanceof CompactionFailure));
      s.result = {...s.result, credential_scope_id: scope}; await rejects('Incompatible', prepareCompaction(s, r));
    }
  }
});
test('supplier_validation_accepts_its_own_opaque_protocol', async () => {
  class VendorStrategy extends CompactionStrategy {
    constructor(readonly original: CompactionBinding) {super();}
    binding(): CompactionBinding {return structuredClone(this.original);}
    validateOutput(output: CompactionOutput): void {
      if (!(output.kind === 'remote_opaque' && object(output.value)?.type === 'vendor_memory' && typeof object(output.value)?.state === 'string')) throw new CompactionFailure('InvalidOutput');
    }
    async compact(): Promise<CompactionCandidate> {return {binding: this.binding(), credential_scope_id: uuid(5),
      output: {kind: 'remote_opaque', value: {type: 'vendor_memory', state: 'opaque'}}, usage: {inputTokens: null, outputTokens: null}, response_id: null};}
  }
  const r = request('remote_opaque'), candidate = await prepareCompaction(new VendorStrategy(r.binding), r);
  assert.ok(candidate.output.kind === 'remote_opaque' && object(candidate.output.value)?.type === 'vendor_memory');
});
test('rejects_model_revision_and_provider_mismatch_before_io', async () => {
  const r = request('text_summary'), s = new Strategy(r, {kind: 'text_summary', value: 'summary'});
  s.current = {...s.current, model: {...s.current.model, revision: 'v2'}}; await rejects('Incompatible', prepareCompaction(s, r)); assert.equal(s.calls, 0);
  s.current = {...r.binding, model: {...r.binding.model, providerId: 'another'}}; await rejects('Incompatible', prepareCompaction(s, r)); assert.equal(s.calls, 0);
});
test('preserves_opaque_item_and_complete_window_without_normalizing_payload', async () => {
  const outputs: CompactionOutput[] = [{kind: 'remote_opaque', value: opaque()}, {kind: 'remote_window', value: [{type: 'message', role: 'user', content: 'keep'}, opaque()]}];
  for (const output of outputs) {const r = request(output.kind); assert.deepEqual((await prepareCompaction(new Strategy(r, output), r)).output, output);}
});
test('empty_provider_window_shape_does_not_override_supplier_validation', async () => {
  const output: CompactionOutput = {kind: 'remote_window', value: []}; validateCompactionOutput(output, 'remote_window', 1024n);
  const r = request('remote_window'); await rejects('InvalidOutput', prepareCompaction(new Strategy(r, output), r));
});
test('rejects_empty_summary_wrong_kind_and_multiple_compaction_items', async () => {
  const cases: readonly [CompactionKind, CompactionOutput][] = [['text_summary', {kind: 'text_summary', value: ' \n'}],
    ['text_summary', {kind: 'remote_opaque', value: opaque()}], ['remote_opaque', {kind: 'remote_opaque', value: {type: 'message', content: 'opaque'}}],
    ['remote_window', {kind: 'remote_window', value: [opaque(), opaque()]}]];
  for (const [kind, output] of cases) {const r = request(kind); await rejects('InvalidOutput', prepareCompaction(new Strategy(r, output), r));}
});
test('failure_is_not_a_successful_truncation_candidate', async () => {
  const r = request('text_summary'), s = new Strategy(r, {kind: 'text_summary', value: 'summary'});
  s.result = new CompactionFailure('Model', new ModelError('IncompleteStream'));
  await assert.rejects(prepareCompaction(s, r), error => error instanceof CompactionFailure && error.code === 'Model' && error.modelError?.code === 'IncompleteStream');
});
test('enforces_persisted_bytes_without_truncating_the_returned_state', async () => {
  const r = {...request('remote_opaque'), max_result_bytes: 32n}; await rejects('OutputBudget', prepareCompaction(new Strategy(r, {kind: 'remote_opaque', value: opaque()}), r));
});
test('trigger_and_effective_window_do_not_subtract_output_limit', () => {
  const budget: CompactionBudget = {context_window_tokens: 1000n, effective_percent: 95, configured_trigger_tokens: 999n, output_reserve_tokens: 100n};
  assert.deepEqual(compactionLimits(budget), [900n, 950n]); assert.equal(shouldCompact(budget, 899n), false); assert.equal(shouldCompact(budget, 900n), true);
  assert.deepEqual(compactionLimits({...budget, output_reserve_tokens: 0n}), [900n, 950n]); assert.deepEqual(compactionLimits({...budget, output_reserve_tokens: 950n}), [900n, 950n]);
  assert.ok(shouldCompact({...budget, effective_percent: 80}, 800n)); assert.equal(compactionLimits({...budget, context_window_tokens: (1n << 64n) - 1n, output_reserve_tokens: 0n})[0], 999n);
});
test('post_compact_continuation_precedes_steer_and_manual_tasks_never_drain_it', () => {
  assert.equal(drainSteerAfterCompaction('manual', false), false); assert.equal(drainSteerAfterCompaction('mid_turn', true), false);
  assert.equal(drainSteerAfterCompaction('mid_turn', false), true); assert.equal(drainSteerAfterCompaction('pre_turn', false), false);
});
test('reset_is_exact_model_bound_without_usage_receipt_or_summary', async () => {
  const original = request('reset_window'), s = new TokenBudgetResetStrategy(original.source.model), r = {...original, binding: s.binding()};
  const candidate = await prepareCompaction(s, r); assert.deepEqual(candidate.output, {kind: 'reset_window'}); assert.equal(candidate.credential_scope_id, null);
  assert.equal(candidate.response_id, null); assert.deepEqual(candidate.usage, {inputTokens: null, outputTokens: null}); assert.equal(s.retentionPolicy(), 'resetWindow');
  assert.throws(() => s.validateOutput({kind: 'text_summary', value: ''}));
  await rejects('Incompatible', prepareCompaction(s, {...r, source: {...r.source, model: {...r.source.model, revision: 'different-revision'}}}));
});
