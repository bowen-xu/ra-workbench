// Original service/workspace_discard.rs: native reviewed identity; retained physical and SQL owner.
import { DurableConversation, SessionError } from '@research-assistant/agent-core/session';
import { StoreError } from '@research-assistant/agent-core/conversation';
import { freshLease, type AgentSessionService } from '../service.mts';
import type { WorkspaceSubmissionService } from '../workspace-submission.mts';
import type { Request } from '../repository/execution-workspaces/discard.mts';
import { LeaseError } from '../workspace.mts';
import { Error as WorkspaceError } from '../workspace-submission/workspace.mts';
import { execute } from '../workspace-submission/workspace/discard.mts';

export async function discardWorkspace(this: AgentSessionService, writing: WorkspaceSubmissionService, request: Request): Promise<void> {
  return this.discardWorkspaceWith(request, () => execute(writing, request));
}

export async function discardWorkspaceWith(this: AgentSessionService, request: Request, operation: () => Promise<void>): Promise<void> {
  request.validate();
  const worker = (async () => {
    let reservation;
    try {
      reservation = this.taskRegistry.reserveIdle(request.binding.conversation_id);
    } catch (cause) {
      if (['Active', 'Capacity'].includes((cause as {
        kind: string;
      }).kind)) {
        throw new WorkspaceError('Lease', new LeaseError('Busy'));
      }
      throw new WorkspaceError('Storage');
    }
    using admission = reservation;
    let retained;
    try {
      retained = this.slot(request.binding.conversation_id, true);
    } catch {
      throw new WorkspaceError('Storage');
    }
    using slot = retained;
    const guard = await slot.lock();
    try {
      if (guard.owner.value === null) {
        try {
          guard.owner.value = await DurableConversation.resume(this.store, freshLease(request.binding.conversation_id));
        } catch (cause) {
          if (!(cause instanceof SessionError && cause.original instanceof StoreError && cause.original.code === 'NotFound')) {
            throw new WorkspaceError('RecoveryRequired');
          }
        }
      }
      const session = guard.owner.value;
      if (session && (session.needsRecovery() || session.projection().activeTurn() !== null)) {
        throw new WorkspaceError('Lease', new LeaseError('Busy'));
      }
      await operation();
    } finally {
      guard.release();
    }
  })();
  return worker;
}
