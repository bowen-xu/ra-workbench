// Original responses_decoder/reasoning.rs, c54f796. Default fixed Codex sections/deltas; duplicated text.done is ignored.
import { ModelError, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import { ReasoningSummaryDraft, ReasoningSummaryIndex } from '@research-assistant/agent-core/protocol';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, type ResponsesDecoder } from '../responses-decoder.mts';

const indexEnvelope = defineSerde<{
  summary_index: bigint | null;
}>({
  kind: 'struct',
  denyUnknown: false,
  fields: { summary_index: { shape: { kind: 'option', item: { kind: 'i64' } } } },
});

export function startSummary(decoder: ResponsesDecoder, id: string): ModelStreamEvent[] {
  if (decoder.summaries.has(id))
    return [];
  decoder.text_bytes += utf8Length(id) + 1n;
  decoder.summary_metadata_bytes += 2n;
  if (decoder.text_bytes > decoder.max_bytes || decoder.text_bytes > (1n << 64n) - 1n || decoder.summary_metadata_bytes > (1n << 64n) - 1n || decoder.summary_metadata_bytes + decoder.retained_bytes > decoder.max_bytes) {
    throw new ModelError('BudgetExceeded');
  }
  decoder.summaries.set(id, new ReasoningSummaryDraft());
  return [{ kind: 'reasoningSummaryStarted', itemId: id }];
}

export function summaryProgress(decoder: ResponsesDecoder, event: JsonValue, kind: string): ModelStreamEvent[] {
  if (decoder.active_item === null || decoder.active_item[1] !== 'reasoning')
    return [];
  const id = decoder.active_item[0];
  let value: bigint | null;
  try {
    value = indexEnvelope.decode(Buffer.from(decoder.raw_data)).summary_index;
  } catch {
    return [];
  }
  if (value === null)
    return [];
  const index = ReasoningSummaryIndex.from(value);
  let text: string | null = null;
  if (kind === 'response.reasoning_summary_text.delta') {
    const delta = field(event, 'delta');
    if (typeof delta !== 'string')
      return [];
    text = delta;
  }
  const draft = decoder.summaries.get(id);
  if (draft === undefined)
    return [];
  decoder.summary_metadata_bytes += draft.metadataGrowth(index);
  decoder.text_bytes += text === null ? 0n : utf8Length(text);
  if (decoder.summary_metadata_bytes > (1n << 64n) - 1n || decoder.text_bytes > (1n << 64n) - 1n || decoder.text_bytes > decoder.max_bytes || decoder.summary_metadata_bytes + decoder.retained_bytes > decoder.max_bytes) {
    throw new ModelError('BudgetExceeded');
  }
  if (text !== null && text !== '') {
    draft.append(index, text);
    return [{
        kind: 'reasoningSummaryDelta',
        itemId: id,
        summaryIndex: index,
        text,
      }];
  }
  if (draft.contains(index))
    return [];
  draft.addPart(index);
  return [{
      kind: 'reasoningSummaryPartAdded',
      itemId: id,
      summaryIndex: index,
    }];
}

export function bufferedBytes(event: ModelStreamEvent): bigint {
  let value: JsonValue;
  switch (event.kind) {
    case 'reasoningSummaryStarted':
      value = { type: 'reasoningSummaryStarted', itemId: event.itemId };
      break;
    case 'reasoningSummaryPartAdded':
      value = {
        type: 'reasoningSummaryPartAdded',
        itemId: event.itemId,
        summaryIndex: event.summaryIndex,
      };
      break;
    case 'reasoningSummaryDelta':
      value = {
        type: 'reasoningSummaryDelta',
        itemId: event.itemId,
        summaryIndex: event.summaryIndex,
        text: event.text,
      };
      break;
    default: return 0n;
  }
  try {
    return BigInt(encodeCanonicalJsonValue(value).length);
  } catch {
    throw new ModelError('InvalidStream');
  }
}
