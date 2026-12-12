// Original stop/commit.rs, c54f796. Commit the source-bearing journal item before returning model feedback.
import { v4 as newUuid } from '../../../../runtime/uuid.mts';
import type { ModelMessage } from '@research-assistant/agent-core/model';
import { ConversationId } from '@research-assistant/agent-core/conversation';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { AgentServiceError, type AgentSessionService } from '../../../service.mts';
import type { RecordedStopRun } from '../stop.mts';

export class StopPromptCommitError extends Error {
  constructor(readonly kind: 'Unmanaged' | 'NoFollowUp' | 'Commit', readonly invocation_id: string, readonly item_id: string | null = null, readonly original?: AgentServiceError) {
    super(kind === 'Unmanaged' ? `stop hook invocation ${invocation_id} requires the managed data interface` : kind === 'NoFollowUp' ? `stop hook invocation ${invocation_id} has no continuation feedback` : `stop hook feedback commit failed (invocation ${invocation_id}, item ${item_id})`, original === undefined ? undefined : { cause: original });
  }
}

export async function persistFollowUp(service: AgentSessionService, record: SubmissionRecord, result: RecordedStopRun, signal?: AbortSignal): Promise<ModelMessage> {
  if (!service.hasLoggedData()) {
    throw new StopPromptCommitError('Unmanaged', result.invocation_id);
  }
  const resolution = result.resolution();
  if (resolution.kind !== 'FollowUp') {
    throw new StopPromptCommitError('NoFollowUp', result.invocation_id);
  }
  const itemId = newUuid();
  const fragments = resolution.parts.map(part => ({ runId: part.run_id, inputText: part.input_text }));
  const message: ModelMessage = {
    kind: 'user',
    sourceItemId: itemId,
    content: fragments.map(part => ({ kind: 'text', text: part.inputText })),
  };
  try {
    await service.commitPayload(ConversationId.fromUuid(record.conversation_id), record.request_id, {
      type: 'itemAccepted',
      turnId: record.turn_id,
      itemId,
      kind: {
        type: 'hookPrompt',
        invocationId: result.invocation_id,
        fragments,
      },
      text: '',
      phase: null,
      source: null,
    }, signal);
  } catch (error) {
    if (!(error instanceof AgentServiceError))
      throw error;
    throw new StopPromptCommitError('Commit', result.invocation_id, itemId, error);
  }
  return message;
}
