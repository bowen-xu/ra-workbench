// Original text_compaction_retry.rs request-copy shrinking, c54f796; Codex e363b08c, Apache-2.0.
import type { ModelMessage, ModelRequest } from '../model/types.mts';
import { toolCallIdentities } from '../model/completed.mts';

export type MutableCompactionRequest = Omit<ModelRequest, 'messages'> & {
  messages: ModelMessage[];
};

export function removeOldest(request: MutableCompactionRequest): boolean {
  const index = request.messages.slice(0, Math.max(0, request.messages.length - 1)).findIndex(item => item.kind !== 'system' && item.kind !== 'developer');
  if (index === -1)
    return false;
  const [removed] = request.messages.splice(index, 1);
  if (removed === undefined)
    return false;
  const calls = new Set([...toolCallIdentities(removed)].map(([id]) => id));
  if (calls.size !== 0) {
    request.messages = request.messages.filter(item => !(item.kind === 'toolResult' && calls.has(item.callId)));
  } else if (removed.kind === 'toolResult') {
    request.messages = request.messages.flatMap<ModelMessage>(item => {
      if (item.kind === 'assistant') {
        return [{
            ...item,
            toolCalls: item.toolCalls.filter(call => call.callId !== removed.callId),
          }];
      }
      if (item.kind === 'canonicalOutput' && item.item.normalized?.type === 'toolCall' && item.item.normalized.callId === removed.callId) {
        return [];
      }
      return [item];
    });
  }
  return true;
}
