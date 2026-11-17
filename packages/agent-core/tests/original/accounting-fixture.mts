// Shared source-only fixture from the original accounting test modules, c54f796.
import {ContextAccounting, Utf8JsonTokenEstimator} from '../../src/context/accounting.mts';
import type {CompactionBudget, CompactionOutput} from '../../src/context/compaction-strategy.mts';
import type {ContextCheckpoint} from '../../src/context/checkpoint.mts';
import type {ModelIdentity} from '../../src/protocol/index.mts';
import type {ModelMessage, ModelUsage} from '../../src/model/types.mts';
import {uuid} from './projection-fixture.mts';
export const model = (): ModelIdentity => ({providerId: 'fixture', modelId: 'text', revision: null});
export const budget = (): CompactionBudget => ({context_window_tokens: 1000n, effective_percent: 95, configured_trigger_tokens: null, output_reserve_tokens: 100n});
export const policy = (value: CompactionBudget | null): ContextAccounting => new ContextAccounting({model: model(), budget: value, unknown_window_trigger_tokens: null, estimator: new Utf8JsonTokenEstimator()});
export const text = (value: string): ModelMessage => ({kind: 'user', content: [{kind: 'text', text: value}], sourceItemId: null});
export const usage = (inputTokens: bigint | null, outputTokens: bigint | null): ModelUsage => ({inputTokens, outputTokens});
export function window(output: CompactionOutput = {kind: 'text_summary', value: 'summary'}): ContextCheckpoint {
  return {schema_version: 1, window_id: uuid(1), conversation_id: uuid(2), turn_id: uuid(3), source_watermark: 0n,
    previous_window_id: null, binding: {model: model(), strategy_id: 'fixture', state_schema: 1,
      kind: output.kind === 'text_summary' ? 'text_summary' : 'remote_opaque'}, credential_scope_id: null,
    phase: 'manual', output, retained: [], canonical_context: null};
}
