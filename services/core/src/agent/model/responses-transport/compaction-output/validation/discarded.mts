// Original validation/discarded.rs, c54f796. Known filtered Codex families are validated, never executed or retained as tool history.
import { readShape, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../../../responses-decoder.mts';
import { string, json, optional, array, structure, enumeration, tagged, ImageDetail } from './schema.mts';

const Summary = tagged({ summary_text: structure({ text: string }) });
const ReasoningContent = tagged({ reasoning_text: structure({ text: string }), text: structure({ text: string }) });
const ShellStatus = enumeration(['completed', 'in_progress', 'incomplete']);
const ShellAction = tagged({
  exec: structure({
    command: array(string),
    timeout_ms: optional({ kind: 'u64' }),
    working_directory: optional(string),
    env: optional({ kind: 'map', item: string }),
    user: optional(string),
  }),
});
const WebKnown = tagged({
  search: structure({ query: optional(string), queries: optional(array(string)) }),
  open_page: structure({ url: optional(string) }),
  find_in_page: structure({ url: optional(string), pattern: optional(string) }),
});
const WebAction: Shape = {
  kind: 'validated',
  shape: json,
  validate(value) {
    const kind = field(value as JsonValue, 'type');
    if (typeof kind !== 'string')
      throw new Error('invalid web action');
    if (['search', 'open_page', 'find_in_page'].includes(kind)) {
      readShape(WebKnown, value);
    }
  },
};
const OutputPart = tagged({
  input_text: structure({ text: string }),
  input_image: structure({ image_url: string, detail: optional(ImageDetail) }),
  input_audio: structure({ audio_url: string }),
  encrypted_content: structure({ encrypted_content: string }),
});
const Output: Shape = {
  kind: 'validated',
  shape: json,
  validate(value) {
    if (typeof value === 'string')
      return;
    readShape(array(OutputPart), value);
  },
};
const Item = tagged({
  additional_tools: structure({ role: string, tools: array(json) }),
  reasoning: structure({
    summary: array(Summary),
    content: optional(array(ReasoningContent)),
    encrypted_content: optional(string),
  }),
  local_shell_call: structure({
    call_id: optional(string),
    status: ShellStatus,
    action: ShellAction,
  }),
  function_call: structure({
    name: string,
    namespace: optional(string),
    arguments: string,
    call_id: string,
  }),
  function_call_output: structure({ call_id: string, output: Output }),
  custom_tool_call: structure({
    status: optional(string),
    call_id: string,
    name: string,
    namespace: optional(string),
    input: string,
  }),
  custom_tool_call_output: structure({
    call_id: string,
    name: optional(string),
    output: Output,
  }),
  tool_search_call: structure({
    call_id: optional(string),
    status: optional(string),
    execution: string,
    arguments: json,
  }),
  tool_search_output: structure({
    call_id: optional(string),
    status: string,
    execution: string,
    tools: array(json),
  }),
  web_search_call: structure({ status: optional(string), action: optional(WebAction) }),
  image_generation_call: structure({
    status: string,
    revised_prompt: optional(string),
    result: string,
  }),
  compaction_trigger: structure({}),
});
const KNOWN = [
  "additional_tools",
  "reasoning",
  "local_shell_call",
  "function_call",
  "function_call_output",
  "custom_tool_call",
  "custom_tool_call_output",
  "tool_search_call",
  "tool_search_output",
  "web_search_call",
  "image_generation_call",
  "compaction_trigger",
];

export function valid(kind: string, item: JsonValue): boolean | null {
  if (!KNOWN.includes(kind))
    return null;
  try {
    readShape(Item, item);
    return true;
  } catch {
    return false;
  }
}
