// Original interrupted-apply rollback, distinct from a completed proposal's independent Undo.
import type { AppStore } from '../../../storage/index.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError } from '../../workspace.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { recoveryError } from './apply-disk.mts';
import { restore } from './disk-restoration.mts';

export type RollbackKind = 'Added' | 'Removed' | 'Replaced';
export const rollbackRemovedProposalFile = (self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) => rollbackFile(self, scope, path, 'Removed');
export const rollbackAddedProposalFile = (self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) => rollbackFile(self, scope, path, 'Added');
export const rollbackReplacedProposalFile = (self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) => rollbackFile(self, scope, path, 'Replaced');

async function rollbackFile(self: WorkspaceSubmissionService, scope: ApplicationScope, path: string, kind: RollbackKind) {
  return worker(async () => {
    try {
      return await rollbackWithIndex(self.store, scope, path, kind, async () => FileIndex.original(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function rollbackWithIndex<P>(store: AppStore, scope: ApplicationScope, path: string, kind: RollbackKind, captureIndex: (path: string) => Promise<FileIndex>) {
  const added = kind === 'Added', replaced = kind === 'Replaced';
  let confirmed: ConfirmedWorkspace;
  try {
    confirmed = await confirmChangeSet({ store }, scope);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const db = await store.connection().catch(() => {
    throw Flow.original(new E('Storage'));
  });
  try {
    try {
      await db.raw.exec('begin immediate');
    } catch {
      throw Flow.original(new E('Storage'));
    }
    let change;
    let index: FileIndex | E;
    try {
      try {
        const saved = await applications.readIn(db.raw, scope, confirmed);
        const file = saved.files.find(file => file.path === path);
        const proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
        change = proposal.changes.find(change => change.path === path);
        if (!file || !change || (added ? change.after : change.before) === null || file.target.kind !== 'Disk' || added && change.before !== null || kind === 'Removed' && change.after !== null || replaced && change.after === null) {
          throw new LeaseError('Conflict');
        }
        if (file.phase === 'restored')
          return saved;
        if (saved.status !== 'applying' && saved.status !== 'recovery_required' || file.phase !== 'dispatched' && file.phase !== 'acknowledged') {
          throw new LeaseError('Conflict');
        }
      } catch (cause) {
        throw Flow.original(E.from(cause));
      }
      try {
        index = await captureIndex(path);
      } catch (cause) {
        if (cause instanceof Flow && cause.kind === 'need') {
          let rolledBack;
          try {
            await db.raw.exec('rollback');
            rolledBack = !db.raw.inTransaction;
          } catch {
            rolledBack = false;
          }
          if (!rolledBack) {
            db.requireRecovery();
            throw Flow.original(new E('RecoveryRequired'));
          }
          throw cause;
        }
        if (cause instanceof Flow && cause.kind === 'fail') {
          index = cause.failure.error;
        } else {
          throw cause;
        }
      }
      try {
        await applications.requireRecoveryIn(db.raw, scope, confirmed);
      } catch (cause) {
        throw Flow.original(E.from(cause));
      }
      try {
        await db.raw.exec('commit');
      } catch {
        throw Flow.original(new E('RecoveryRequired'));
      }
    } finally {
      if (db.raw.inTransaction) {
        try {
          await db.raw.exec('rollback');
        } catch { }
      }
    }
    try {
      const restored = await restore(store, db.raw, scope.workspaceResource, scope.operation, change, index);
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw new E('Storage');
      }
      try {
        await restored.updateIndex(db.raw, scope.workspaceResource, path);
        await applications.acknowledgeDiskRestoredIn(db.raw, scope, path, restored.actual, confirmed);
        const state = await applications.readIn(db.raw, scope, confirmed);
        if (state.files.every(file => file.phase === 'pending' || file.phase === 'restored')) {
          await applications.finishRollbackIn(db.raw, scope, confirmed);
        }
        const result = await applications.readIn(db.raw, scope, confirmed);
        try {
          await db.raw.exec('commit');
        } catch {
          throw new E('RecoveryRequired');
        }
        return result;
      } finally {
        if (db.raw.inTransaction) {
          try {
            await db.raw.exec('rollback');
          } catch { }
        }
      }
    } catch (cause) {
      throw Flow.original(recoveryError(E.from(cause)));
    }
  } finally {
    await db.close();
  }
}
