// Original compaction_output/validation.rs, c54f796. Fixed Codex models.rs validation only; never reserialize away provider extensions.
import { readShape } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../../responses-decoder.mts';
import * as discarded from './validation/discarded.mts';
import { string, json, optional, array, structure, enumeration, tagged, ImageDetail } from './validation/schema.mts';

export { string, json, optional, array, structure, enumeration, tagged, ImageDetail } from './validation/schema.mts';
const Content = tagged({
  input_text: structure({ text: string }),
  output_text: structure({ text: string }),
  input_image: structure({ image_url: string, detail: optional(ImageDetail) }),
  input_audio: structure({ audio_url: string }),
});
const AgentContent = tagged({
  input_text: structure({ text: string }),
  encrypted_content: structure({ encrypted_content: string }),
});
const RetainedItem = tagged({
  message: structure({
    role: string,
    content: array(Content),
    phase: optional(enumeration(['commentary', 'final_answer'])),
  }),
  agent_message: structure({
    author: string,
    recipient: string,
    content: array(AgentContent),
  }),
  compaction: structure({ encrypted_content: string }),
  compaction_summary: structure({ encrypted_content: string }),
  context_compaction: structure({ encrypted_content: optional(string) }),
});
const Envelope = structure({
  id: optional(string),
  internal_chat_message_metadata_passthrough: optional(structure({ turn_id: optional(string) })),
});

export function validEnvelope(item: JsonValue): boolean {
  const metadata = field(item, 'internal_chat_message_metadata_passthrough');
  if (metadata !== null && (typeof metadata !== 'object' || Array.isArray(metadata))) {
    return false;
  }
  try {
    readShape(Envelope, item);
    return true;
  } catch {
    return false;
  }
}

export function valid(item: JsonValue): boolean {
  const kind = field(item, 'type');
  if (typeof kind !== 'string')
    return false;
  const known = discarded.valid(kind, item);
  if (known !== null) {
    return known && (kind === 'compaction_trigger' || kind === 'additional_tools' ? (kind === 'compaction_trigger' || field(item, 'id') === null || typeof field(item, 'id') === 'string') : validEnvelope(item));
  }
  if (!['message', 'agent_message', 'compaction', 'compaction_summary', 'context_compaction'].includes(kind)) {
    return true;
  }
  if (!validEnvelope(item))
    return false;
  try {
    readShape(RetainedItem, item);
    return true;
  } catch {
    return false;
  }
}
