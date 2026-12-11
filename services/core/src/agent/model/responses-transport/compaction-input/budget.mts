import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original compaction_input/budget.rs, c54f796. Tail-only Codex compact_remote rewrite e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, type ModelRequest } from '@research-assistant/agent-core/model';
import { accounting, compaction_strategy } from '@research-assistant/agent-core/context';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../../responses-decoder.mts';

export const TRUNCATED = 'Output exceeded the available model context and was truncated';

export function trimBody(body: Record<string, JsonValue>, request: ModelRequest, inputAccounting: accounting.ContextAccounting | null): void {
  if (inputAccounting === null)
    return;
  if (!ownedValueEqual(inputAccounting.model, request.model)) {
    throw new ModelError('InvalidRequest');
  }
  const budget = inputAccounting.budget;
  if (budget === null)
    return;
  try {
    compaction_strategy.compactionLimits(budget);
  } catch {
    throw new ModelError('InvalidRequest');
  }
  const effective = budget.context_window_tokens * BigInt(budget.effective_percent) / 100n;
  const toolTokens = inputAccounting.estimator.estimate([], request.tools);
  if (toolTokens === null)
    return;
  const input = body.input;
  if (!Array.isArray(input))
    throw new ModelError('InvalidRequest');
  const end = input.length - (field(input.at(-1), 'type') === 'compaction_trigger' ? 1 : 0);
  for (let index = end - 1; index >= 0; index--) {
    const tokens = inputAccounting.estimator.estimateCompaction({ kind: 'remote_window', value: structuredClone(input.slice(0, end)) });
    if (tokens === null)
      break;
    const total = tokens + toolTokens;
    if (total > (1n << 64n) - 1n)
      throw new ModelError('BudgetExceeded');
    if (total <= effective)
      break;
    if (!rewrite(input[index]))
      break;
  }
}

export function rewrite(item: JsonValue): boolean {
  if (!isJsonObject(item))
    return false;
  switch (item.type) {
    case 'function_call_output':
    case 'custom_tool_call_output': {
      const output = item.output;
      if (typeof output !== 'string' && !Array.isArray(output))
        return false;
      let error: Record<string, JsonValue> | null = null;
      if (typeof output === 'string') {
        try {
          const value = decodeJsonValue(Buffer.from(output));
          if (isJsonObject(value) && Object.keys(value).length === 2 && value.is_error === true && typeof value.content === 'string') {
            error = { ...value };
          }
        } catch { }
      }
      if (error !== null) {
        error.content = TRUNCATED;
        Object.assign(item, { output: new TextDecoder().decode(encodeCanonicalJsonValue(error)) });
      } else {
        Object.assign(item, { output: TRUNCATED });
      }
      return true;
    }
    case 'tool_search_output':
      if (Array.isArray(item.tools)) {
        Object.assign(item, { tools: [] });
        return true;
      }
      return false;
    default: return false;
  }
}
