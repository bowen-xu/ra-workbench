// Original dispatched-disk reconciliation proves the destination; it never mutates that destination again.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppStore } from '../../../storage/index.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { DiskTarget, LeaseError } from '../../workspace.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { confirmDisk, recoveryError } from './apply-disk.mts';

export const reconcileAddedProposalFile = (self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) => reconcileDiskFile(self, scope, path, true);
export const reconcileDiskProposalFile = (self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) => reconcileDiskFile(self, scope, path, false);

async function reconcileDiskFile(self: WorkspaceSubmissionService, scope: ApplicationScope, path: string, addedOnly: boolean) {
  return worker(async () => {
    try {
      return await reconcileWithIndex(self.store, scope, path, addedOnly, async () => FileIndex.original(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function reconcileWithIndex<P>(store: AppStore, scope: ApplicationScope, path: string, addedOnly: boolean, captureIndex: (path: string) => Promise<FileIndex>) {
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
    let saved, change;
    let index: FileIndex | E;
    try {
      try {
        saved = await applications.readIn(db.raw, scope, confirmed);
        const file = saved.files.find(file => file.path === path);
        const proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
        change = proposal.changes.find(change => change.path === path);
        if (!file || !change || file.target.kind !== 'Disk' || addedOnly && change.before !== null) {
          throw new LeaseError('Conflict');
        }
        if (file.phase === 'acknowledged')
          return saved;
        if (file.phase !== 'dispatched' || saved.status !== 'applying' && saved.status !== 'recovery_required') {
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
    let source: string;
    try {
      source = join(await realpath(store.workspaceResourceDirectory()), scope.workspaceResource, 'source');
    } catch {
      throw Flow.original(new E('Storage'));
    }
    let target: DiskTarget;
    try {
      target = await DiskTarget.open(source, path);
    } catch {
      throw Flow.original(new E('RecoveryRequired'));
    }
    let actual;
    try {
      if (change.before !== null) {
        try {
          await target.reconcilePreserved(scope.operation, change.before);
        } catch {
          throw Flow.original(new E('RecoveryRequired'));
        }
      }
      if (change.after !== null) {
        try {
          actual = await target.reconcileCreate(scope.operation, change.after);
        } catch {
          throw Flow.original(new E('RecoveryRequired'));
        }
      } else {
        let observed;
        try {
          observed = await target.observe();
        } catch {
          throw Flow.original(new E('RecoveryRequired'));
        }
        if (change.before === null || observed !== null) {
          throw Flow.original(new E('RecoveryRequired'));
        }
        actual = null;
      }
    } finally {
      await target[Symbol.asyncDispose]();
    }
    if (index instanceof E)
      throw Flow.original(recoveryError(index));
    try {
      return await confirmDisk(index, db, scope, path, change.before, actual, confirmed);
    } catch (cause) {
      throw Flow.original(recoveryError(E.from(cause)));
    }
  } finally {
    await db.close();
  }
}
