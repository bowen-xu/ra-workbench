// Original responses_decoder/compaction.rs, c54f796. Dedicated Codex V2 collector e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, string, type ResponsesDecoder } from '../responses-decoder.mts';
import * as failure from './failure.mts';

export function decodeCompactionEvent(decoder: ResponsesDecoder, event: JsonValue, kind: string): ModelStreamEvent[] {
  switch (kind) {
    case 'response.output_item.done': {
      const item = field(event, 'item');
      if (!['compaction', 'compaction_summary'].includes(String(field(item, 'type')))) {
        return [];
      }
      const id = field(item, 'id');
      if (typeof field(item, 'encrypted_content') !== 'string' || id !== null && typeof id !== 'string') {
        throw new ModelError('InvalidStream');
      }
      let bytes;
      try {
        bytes = encodeCanonicalJsonValue(item);
      } catch {
        throw new ModelError('InvalidStream');
      }
      decoder.chargeItemBytes(BigInt(bytes.length));
      decoder.output.push(structuredClone(item));
      return [];
    }
    case 'response.completed': {
      const response = field(event, 'response');
      string(response, 'id');
      if (decoder.output.length !== 1)
        throw new ModelError('InvalidStream');
      const events: ModelStreamEvent[] = [];
      if (field(response, 'usage') !== null) {
        events.push({ kind: 'usage', usage: decoder.usage() });
      }
      decoder.closed = true;
      decoder.completed = true;
      events.push({
        kind: 'completed',
        reason: 'stop',
        endTurn: null,
      });
      return events;
    }
    case 'response.incomplete': throw new ModelError('IncompleteStream');
    case 'response.failed':
    case 'error': throw failure.decode(event, kind);
    default: return [];
  }
}
