// Original execution/request_history_ref.rs: capture immutable provenance without inventing closed turns.
import { ModelError, validateCapturedHistory, type CapturedHistoryRef } from '@research-assistant/agent-core/model';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';

export function capture(history: ConversationProjection, afterSeq: bigint): CapturedHistoryRef {
  if (afterSeq > history.seq() || history.hasUnknownToolOutcome()) {
    throw new ModelError('InvalidRequest');
  }
  const turns = history.turnOrder().flatMap(turnId => {
    const turn = history.turn(turnId);
    if (!turn || turn.taskKind !== 'regular')
      return [];
    return [{
        turnId,
        userItemIds: turn.itemOrder.filter(id => {
          const item = turn.items.get(id);
          return item !== undefined && (item.kind.type === 'userMessage' || typeof item.kind === 'object' && item.kind.type === 'hookPrompt') && item.completed && !item.interrupted;
        }),
      }];
  });
  const captured = {
    conversationId: history.conversationId(),
    throughSeq: history.seq(),
    afterSeq,
    turns,
  };
  validateCapturedHistory(captured);
  return captured;
}
