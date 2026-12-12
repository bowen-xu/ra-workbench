// Existing retained status worker observes an intent and never installs an execution task.
import type { WorkspaceSubmissionService } from '../workspace-submission.mts';
import type { Intent } from '../repository/workspace-start-inspection.mts';
import { SqlImmediateDiagnostic } from '../../data-interface/sql-immediate/types.mts';
import type { WorkspaceStartInspection } from '../../data-interface/sql-immediate/workspace-start-status.mts';

export async function inspectWorkspaceStart(self: WorkspaceSubmissionService, intent: Intent): Promise<WorkspaceStartInspection> {
  const operation = intent.requestId;
  const database = self.store.sharedAgentConnection();
  try {
    return await self.workerRetention().spawn(() => database.inspectWorkspaceStart(intent));
  } catch {
    return {
      kind: 'unconfirmed',
      detail: SqlImmediateDiagnostic.forOperation(operation, undefined, 'workspace-start-status', 'workspace_start_inspection_worker_unavailable'),
    };
  }
}
