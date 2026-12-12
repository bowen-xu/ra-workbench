// Original frozen input, never a submission receipt: submission/history.rs at c54f796.
import type { SubmissionInput, SubmissionRecord } from '../submission.mts';

export interface HistoricalTurnInput {
  readonly conversation_id: string;
  readonly source_conversation_id: string;
  readonly turn_id: string;
  readonly context_snapshot_id: string;
  readonly input: SubmissionInput;
}
export const HistoricalTurnInput = {
  fromRecord(conversationId: string, record: SubmissionRecord): HistoricalTurnInput {
    return {
      conversation_id: conversationId,
      source_conversation_id: record.conversation_id,
      turn_id: record.turn_id,
      context_snapshot_id: record.context_snapshot_id,
      input: structuredClone(record.input),
    };
  },
};
