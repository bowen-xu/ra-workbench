// Original remote_compaction_input.rs, c54f796; Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import type { ContextTokenEstimator, ContextAccounting } from './accounting.mts';
import type { ContextCheckpoint } from './checkpoint.mts';
import type { ModelIdentity } from '../protocol/index.mts';
import { ModelError } from '../model/types.mts';
import type { ModelMessage, ToolDefinition } from '../model/types.mts';
import { compactionLimits } from './compaction-strategy.mts';

const TRUNCATED_OUTPUT = 'Output exceeded the available model context and was truncated';

export function prepareModelInput(producer: ModelIdentity, accounting: ContextAccounting, messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): ModelMessage[] {
  const model = accounting.model;
  if (producer.providerId !== model.providerId || producer.modelId !== model.modelId || producer.revision !== model.revision) {
    throw new ModelError('InvalidRequest');
  }
  const budget = accounting.budget;
  if (budget === null)
    return structuredClone([...messages]);
  try {
    compactionLimits(budget);
  } catch {
    throw new ModelError('InvalidRequest');
  }
  const effective = budget.context_window_tokens * BigInt(budget.effective_percent) / 100n;
  return prepareRemoteInput(messages, tools, checkpoint, accounting.estimator, effective);
}

export function prepareRemoteInput(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null, estimator: ContextTokenEstimator, effectiveWindow: bigint): ModelMessage[] {
  if (effectiveWindow === 0n)
    throw new ModelError('InvalidRequest');
  const prepared = structuredClone([...messages]);
  for (let index = prepared.length - 1; index >= 0; index--) {
    const tokens = estimator.estimateWindow(prepared, tools, checkpoint);
    if (tokens === null || tokens <= effectiveWindow)
      break;
    const message = prepared[index];
    if (message?.kind !== 'toolResult')
      break;
    prepared[index] = { ...message, content: TRUNCATED_OUTPUT };
  }
  return prepared;
}
