// Original responses_accounting.rs, c54f796; Codex e363b08c opaque-state length heuristic, Apache-2.0, Copyright 2025 OpenAI.
import { accounting, compaction_strategy } from '@research-assistant/agent-core/context';
import type { ModelMessage, ToolDefinition } from '@research-assistant/agent-core/model';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

const U64_MAX = (1n << 64n) - 1n;
const ceil4 = (value: bigint) => (value + 3n) / 4n;
const opaque = (length: bigint) => {
  const visible = (length > U64_MAX / 3n ? U64_MAX : length * 3n) / 4n;
  return ceil4(visible > 650n ? visible - 650n : 0n);
};
const object = (value: JsonValue | undefined): value is Record<string, JsonValue> => value !== null && typeof value === 'object' && !Array.isArray(value);

export class ResponsesContextEstimator extends accounting.ContextTokenEstimator {
  readonly inner = new accounting.Utf8JsonTokenEstimator();
  estimate(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]) {
    return this.inner.estimate(messages, tools);
  }
  override textByteBudget(tokens: bigint) {
    return this.inner.textByteBudget(tokens);
  }
  override estimateCompaction(output: compaction_strategy.CompactionOutput): bigint | null {
    if (output.kind === 'text_summary' || output.kind === 'reset_window')
      return 0n;
    if (output.kind === 'remote_window') {
      let total = 0n;
      for (const item of output.value) {
        const tokens = wireItemTokens(item);
        if (tokens === null || total + tokens > U64_MAX)
          return null;
        total += tokens;
      }
      return total;
    }
    if (output.kind === 'remote_opaque' && object(output.value) && ['compaction', 'compaction_summary'].includes(String(output.value.type)) && typeof output.value.encrypted_content === 'string') {
      return opaque(utf8Length(output.value.encrypted_content));
    }
    return null;
  }
}

export function wireItemTokens(item: JsonValue): bigint | null {
  if (!object(item))
    return null;
  const type = item.type;
  if (type === 'compaction' || type === 'compaction_summary') {
    return new ResponsesContextEstimator().estimateCompaction({ kind: 'remote_opaque', value: structuredClone(item) });
  }
  if (![
    "message",
    "function_call",
    "function_call_output",
    "custom_tool_call",
    "custom_tool_call_output",
    "local_shell_call",
    "tool_search_call",
    "tool_search_output",
    "reasoning",
  ].includes(String(type)) && !(type === undefined && typeof item.role === 'string')) {
    return null;
  }
  for (const key of ['content', 'output']) {
    if (Array.isArray(item[key]) && item[key].some(part => object(part) && ['input_image', 'input_audio'].includes(String(part.type)))) {
      return null;
    }
  }
  const text = structuredClone({ ...item });
  let extra = 0n;
  if (Object.hasOwn(item, 'encrypted_content')) {
    if (typeof item.encrypted_content !== 'string')
      return null;
    extra = opaque(utf8Length(item.encrypted_content));
    text.encrypted_content = '';
  }
  let bytes;
  try {
    bytes = encodeCanonicalJsonValue(text);
  } catch {
    return null;
  }
  const result = ceil4(BigInt(bytes.length)) + extra;
  return result > U64_MAX ? null : result;
}
