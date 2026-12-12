import type { QueueStartInspection } from '../../data-interface/sql-immediate/queued-start-status.mts';
// Original queued preview status and scope checked repository reads.
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../workspace-submission.mts';
import { confirmScope, unbound, type ConfirmedScope } from './scope.mts';
import * as inputQueue from '../repository/input-queue.mts';
import type { QueueStartIntent } from '../repository/input-queue/start-inspection.mts';
import { SqlImmediateDiagnostic } from '../../data-interface/sql-immediate/types.mts';

export { prepareQueuePreview, readQueuePreviewPrepareStatus } from './queue-preview/prepare.mts';
export { cancelQueuePreview, readQueuePreviewCancelStatus } from './queue-preview/cancel.mts';
export type { QueuePreviewPrepared as PreparedWorkspaceQueuePreview } from '../../data-interface/sql-immediate/preview-prepare.mts';

export class WorkspaceQueuePreviewError extends Error {
  constructor(readonly kind: 'Writing' | 'Storage', readonly original: unknown) {
    super(original instanceof Error ? original.message : String(original), { cause: original });
  }
}

export async function inspectQueuedStart(self: WorkspaceSubmissionService, intent: QueueStartIntent): Promise<QueueStartInspection> {
  try {
    return await self.workerRetention().spawn(() => self.store.sharedAgentConnection().inspectQueueStart(intent));
  } catch {
    return {
      kind: 'unconfirmed',
      detail: SqlImmediateDiagnostic.forOperation(intent.requestId, undefined, 'queue-start-status', 'queue_start_inspection_worker_unavailable'),
    };
  }
}

export async function pauseQueueForTurn(self: WorkspaceSubmissionService, conversation: string, turn: string) {
  try {
    return await self.workerRetention().spawn(async () => {
      const db = await self.store.connection().catch(() => {
        throw new inputQueue.Error('Storage');
      });
      try {
        return await inputQueue.pauseForTurnChecked(db.raw, conversation, turn);
      } finally {
        await db.close();
      }
    });
  } catch (cause) {
    if (cause instanceof inputQueue.Error)
      throw cause;
    throw new inputQueue.Error('Storage');
  }
}

export async function listUnstartedQueueAdmissions(self: WorkspaceSubmissionService, workspaceResource: string, conversation: string, after: string | null, limit: number) {
  try {
    return await self.workerRetention().spawn(async () => {
      // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
      let scope: ConfirmedScope;
      try {
        scope = await confirmScope(self, conversation, workspaceResource);
      } catch (cause) {
        throw new inputQueue.Error(unbound(cause) ? 'Closed' : 'Storage');
      }
      const db = await self.store.connection().catch(() => {
        throw new inputQueue.Error('Storage');
      });
      try {
        return await inputQueue.listUnstartedChecked(db.raw, conversation, after, limit, async (db) => {
          try {
            await scope.checkBinding(db);
          } catch (cause) {
            throw new inputQueue.Error(cause instanceof WorkspaceSubmissionError && cause.kind === 'Unbound' ? 'Closed' : 'Storage');
          }
        });
      } finally {
        await db.close();
      }
    });
  } catch (cause) {
    if (cause instanceof inputQueue.Error)
      throw cause;
    throw new inputQueue.Error('Storage');
  }
}

export async function readPendingQueuePreview(self: WorkspaceSubmissionService, workspaceResource: string, conversation: string) {
  try {
    return await self.workerRetention().spawn(async () => {
      // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
      let scope: ConfirmedScope;
      try {
        scope = await confirmScope(self, conversation, workspaceResource);
      } catch (cause) {
        throw new inputQueue.Error(unbound(cause) ? 'Closed' : 'Storage');
      }
      const db = await self.store.connection().catch(() => {
        throw new inputQueue.Error('Storage');
      });
      try {
        return await inputQueue.readPendingPreviewChecked(db.raw, conversation, async (db) => {
          try {
            await scope.checkBinding(db);
          } catch (cause) {
            throw new inputQueue.Error(cause instanceof WorkspaceSubmissionError && cause.kind === 'Unbound' ? 'Closed' : 'Storage');
          }
        });
      } finally {
        await db.close();
      }
    });
  } catch (cause) {
    if (cause instanceof inputQueue.Error)
      throw cause;
    throw new inputQueue.Error('Storage');
  }
}
