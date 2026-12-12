// Original ordinary preview cancellation: one typed SQL transaction and original proof.
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { CancelPreviewIntent } from '../../../data-interface/sql-immediate/preview-cancel.mts';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../../data-interface/sql-immediate/types.mts';
import { confirmScope, queueRefusal } from '../scope.mts';

export async function cancelQueuePreview(self: WorkspaceSubmissionService, workspaceResource: string, conversation: string, request: string, revision: bigint, input: string, previewRequest: string) {
  const intent: CancelPreviewIntent = {
    resourceId: workspaceResource,
    conversationId: conversation,
    requestId: request,
    expectedQueueRevision: revision,
    inputId: input,
    previewRequestId: previewRequest,
  };
  const database = self.store.sharedAgentConnection();
  try {
    await using retention = self.workerRetention();
    return (await retention.spawn(async () => {
      // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
      try {
        await confirmScope(self, conversation, workspaceResource);
      } catch (cause) {
        throw queueRefusal(cause);
      }
      return database.cancelQueuePreview(intent);
    }))[0];
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw cause;
    throw workerFailure(request, true);
  }
}

export async function readQueuePreviewCancelStatus(self: WorkspaceSubmissionService, intent: CancelPreviewIntent) {
  intent = structuredClone(intent);
  const database = self.store.sharedAgentConnection();
  const operation = intent.requestId;
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(() => database.queuePreviewCancelStatus(intent));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw cause;
    throw workerFailure(operation, false);
  }
}

function workerFailure(operation: string, writing: boolean) {
  return new SqlImmediateFailure(writing ? 'Unknown' : 'Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, writing ? 'queue-preview-cancel' : 'queue-preview-cancel-status', 'worker_join_failed'));
}
