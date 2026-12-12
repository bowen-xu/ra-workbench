// Original responses_decoder/messages.rs, c54f796. Per-message boundaries from Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import type { AssistantMessagePhase } from '@research-assistant/agent-core/protocol';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, string, type ResponsesDecoder } from '../responses-decoder.mts';
import { contentTextField } from '../responses-native.mts';

export function phase(item: JsonValue): AssistantMessagePhase | null {
  const value = field(item, 'phase');
  if (value === null)
    return null;
  if (value === 'commentary')
    return 'commentary';
  if (value === 'final_answer')
    return 'finalAnswer';
  throw new ModelError('InvalidStream');
}

export function restoreMessagePhase(decoder: ResponsesDecoder, item: Record<string, JsonValue>): void {
  if (item.type !== 'message' || item.phase != null || typeof item.id !== 'string')
    return;
  const phase = decoder.message_phases.get(item.id);
  if (phase === 'commentary') {
    item.phase = 'commentary';
  } else if (phase === 'finalAnswer')
    item.phase = 'final_answer';
}

export function startMessage(decoder: ResponsesDecoder, id: string, phase: AssistantMessagePhase | null): ModelStreamEvent[] {
  if (decoder.message_phases.has(id))
    return [];
  decoder.text_bytes += utf8Length(id) + 1n;
  if (decoder.text_bytes > decoder.max_bytes || decoder.text_bytes > (1n << 64n) - 1n) {
    throw new ModelError('BudgetExceeded');
  }
  decoder.message_phases.set(id, phase);
  return [{
      kind: 'assistantMessageStarted',
      itemId: id,
      phase,
    }];
}

export function messageDone(decoder: ResponsesDecoder, item: JsonValue): ModelStreamEvent[] {
  if (string(item, 'role') !== 'assistant')
    throw new ModelError('InvalidStream');
  const id = string(item, 'id');
  const donePhase = phase(item);
  const events = startMessage(decoder, id, donePhase);
  const startPhase = decoder.message_phases.get(id) ?? null;
  decoder.message_phases.set(id, donePhase ?? startPhase);
  const content = field(item, 'content');
  if (!Array.isArray(content))
    throw new ModelError('InvalidStream');
  let complete = '';
  for (const part of content) {
    const key = contentTextField(part);
    if (key !== null) {
      const text = field(part, key);
      if (typeof text !== 'string')
        throw new ModelError('InvalidStream');
      complete += text;
    }
  }
  const streamed = decoder.text.get(id) ?? '';
  decoder.text.delete(id);
  if (complete.startsWith(streamed)) {
    const suffix = complete.slice(streamed.length);
    if (suffix !== '')
      events.push({
        kind: 'assistantTextDelta',
        itemId: id,
        text: suffix,
      });
  }
  return events;
}
