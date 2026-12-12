// Original whole-plan disk compensation: validate editor receipts first, then deterministic reverse path order.
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError } from '../../workspace.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Error as E, worker, confirmChangeSet } from '../workspace.mts';
import * as rollback from './rollback-removed.mts';

export const rollbackDiskProposal = (self: WorkspaceSubmissionService, scope: ApplicationScope) => rollbackPlan(self, scope, false);
export const rollbackProposalRemainder = (self: WorkspaceSubmissionService, scope: ApplicationScope) => rollbackPlan(self, scope, true);

async function rollbackPlan(self: WorkspaceSubmissionService, scope: ApplicationScope, allowResolvedEditors: boolean) {
  const [saved, changes] = await worker(async () => {
    const confirmed = await confirmChangeSet(self, scope);
    const db = await self.store.connection().catch(() => {
      throw new E('Storage');
    });
    try {
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw new E('Storage');
      }
      try {
        const saved = await applications.readIn(db.raw, scope, confirmed);
        const proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
        for (const file of saved.files) {
          if (file.phase === 'conflict')
            throw new LeaseError('Conflict');
          if (file.target.kind !== 'Disk') {
            if (!allowResolvedEditors)
              throw new LeaseError('Conflict');
            const receipt = await applications.readEditorRestorationIn(db.raw, scope, file.path, confirmed);
            const resolved = file.phase === 'pending' ? receipt === null : file.phase === 'restored' && receipt !== null && receipt.result_revision !== null;
            if (!resolved)
              throw new LeaseError('Conflict');
          }
        }
        if (saved.status === 'rolled_back')
          return [saved, []] as const;
        await applications.requireRecoveryIn(db.raw, scope, confirmed);
        if (saved.files.every(file => file.phase === 'pending' || file.phase === 'restored')) {
          await applications.finishRollbackIn(db.raw, scope, confirmed);
        }
        const result = await applications.readIn(db.raw, scope, confirmed);
        try {
          await db.raw.exec('commit');
        } catch {
          throw new E('RecoveryRequired');
        }
        return [result, proposal.changes] as const;
      } finally {
        if (db.raw.inTransaction) {
          try {
            await db.raw.exec('rollback');
          } catch { }
        }
      }
    } finally {
      await db.close();
    }
  });
  if (saved.status === 'rolled_back')
    return saved;
  let latest = saved;
  for (const file of [...saved.files].reverse()) {
    if (file.phase === 'pending' || file.phase === 'restored')
      continue;
    const change = changes.find(change => change.path === file.path);
    if (!change)
      throw new LeaseError('Conflict');
    if (change.before === null && change.after !== null) {
      latest = await rollback.rollbackAddedProposalFile(self, scope, file.path);
    } else if (change.before !== null && change.after === null) {
      latest = await rollback.rollbackRemovedProposalFile(self, scope, file.path);
    } else if (change.before !== null && change.after !== null) {
      latest = await rollback.rollbackReplacedProposalFile(self, scope, file.path);
    } else {
      throw new LeaseError('Conflict');
    }
  }
  return latest;
}
