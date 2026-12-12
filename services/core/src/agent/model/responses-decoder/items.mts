// Original responses_decoder/items.rs, c54f796; Codex missing streamed identity and done admission, Apache-2.0, Copyright 2025 OpenAI.
import { v7 as nowV7 } from '../../../runtime/uuid.mts';
import { ModelError, CompletedModelItemSerde, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, string, type ResponsesDecoder } from '../responses-decoder.mts';
import { capture, record } from '../responses-native.mts';
import { phase } from './messages.mts';

export function itemId(item: JsonValue): string | null {
  const id = field(item, 'id');
  if (id === null || id === '')
    return null;
  if (typeof id === 'string')
    return id;
  throw new ModelError('InvalidStream');
}
export const localItemId = (kind: string): string => `${kind === 'message' ? 'msg' : kind === 'function_call' ? 'fc' : kind === 'reasoning' ? 'rs' : kind === 'web_search_call' ? 'ws' : 'item'}_${nowV7()}`;

export function itemAdded(decoder: ResponsesDecoder, item: JsonValue): ModelStreamEvent[] {
  const kind = string(item, 'type');
  const id = itemId(item) ?? localItemId(kind);
  if (decoder.item_ids.has(id) || decoder.pending_items.has(id)) {
    throw new ModelError('InvalidStream');
  }
  decoder.pending_items.set(id, kind);
  decoder.chargeItemBytes(utf8Length(id) + utf8Length(kind) + 1n);
  decoder.active_item = [id, kind];
  if (kind === 'message') {
    if (string(item, 'role') !== 'assistant' || decoder.message_phases.has(id)) {
      throw new ModelError('InvalidStream');
    }
    return decoder.startMessage(id, phase(item));
  }
  if (kind === 'reasoning')
    return decoder.startSummary(id);
  return [];
}

export function messageDeltaId(decoder: ResponsesDecoder, event: JsonValue): string {
  const observed = field(event, 'item_id');
  let id: string;
  if (observed === null) {
    if (decoder.active_item === null || decoder.active_item[1] !== 'message') {
      throw new ModelError('InvalidStream');
    }
    id = decoder.active_item[0];
  } else if (typeof observed === 'string' && observed !== '') {
    id = observed;
  } else {
    throw new ModelError('InvalidStream');
  }
  const pending = decoder.pending_items.get(id);
  if (pending !== undefined && pending !== 'message') {
    throw new ModelError('InvalidStream');
  }
  if (pending === undefined)
    decoder.pending_items.set(id, 'message');
  if (decoder.active_item === null)
    decoder.active_item = [id, 'message'];
  return id;
}

export function itemDone(decoder: ResponsesDecoder, original: JsonValue): ModelStreamEvent[] {
  const kind = string(original, 'type'), observed = itemId(original);
  let id: string;
  if (observed !== null) {
    if (decoder.active_item !== null && decoder.active_item[1] === kind && decoder.active_item[0] !== observed && !decoder.pending_items.has(observed)) {
      throw new ModelError('InvalidStream');
    }
    id = observed;
  } else if (decoder.active_item !== null) {
    if (decoder.active_item[1] !== kind)
      throw new ModelError('InvalidStream');
    id = decoder.active_item[0];
  } else {
    id = localItemId(kind);
  }
  const known = decoder.pending_items.get(id);
  if (known !== undefined && known !== kind || decoder.item_ids.has(id)) {
    throw new ModelError('InvalidStream');
  }
  decoder.item_ids.add(id);
  const item = record(structuredClone(original));
  item.id = id;
  decoder.pending_items.delete(id);
  if (decoder.active_item?.[0] === id)
    decoder.active_item = null;
  const events: ModelStreamEvent[] = [];
  if (kind === 'function_call') {
    if (BigInt(decoder.call_ids.size) >= decoder.max_calls) {
      throw new ModelError('BudgetExceeded');
    }
    const callId = string(item, 'call_id');
    if (decoder.call_ids.has(callId))
      throw new ModelError('InvalidStream');
    decoder.call_ids.add(callId);
  } else if (kind === 'message') {
    events.push(...decoder.messageDone(item));
    decoder.restoreMessagePhase(item);
  } else if (kind === 'reasoning') {
    const draft = decoder.summaries.get(id);
    decoder.summaries.delete(id);
    if (draft !== undefined) {
      const bytes = draft.metadataBytes();
      if (bytes > decoder.summary_metadata_bytes)
        throw new ModelError('InvalidStream');
      decoder.summary_metadata_bytes -= bytes;
    }
  } else if (kind === 'web_search_call') {
    // Server-managed web search item; captured losslessly as native output without client tool execution.
  } else {
    throw new ModelError('UnsupportedResponseType');
  }
  if (decoder.native_scope === null)
    throw new ModelError('InvalidStream');
  const completed = capture(item, decoder.native_scope, decoder.response_id, decoder.actual_model === null ? null : decoder.modelIdentity(decoder.actual_model));
  let bytes;
  try {
    bytes = CompletedModelItemSerde.encode(completed);
  } catch {
    throw new ModelError('InvalidStream');
  }
  decoder.chargeItemBytes(BigInt(bytes.length));
  events.push({ kind: 'outputItemDone', item: completed });
  decoder.output.push(item);
  return events;
}
