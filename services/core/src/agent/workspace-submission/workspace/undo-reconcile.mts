// Original explicit reconciliation of an inverse effect, without replaying its write.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppStore } from '../../../storage/index.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { DiskTarget, LeaseError } from '../../workspace.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { recoveryError } from './apply-disk.mts';
import { confirmDisk } from './undo-disk.mts';

export async function reconcileDiskUndoFile(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, path: string) {
  return worker(async () => {
    try {
      return await reconcileWithIndex(self.store, original, operation, path, async () => FileIndex.original(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function reconcileWithIndex<P>(store: AppStore, original: ApplicationScope, operation: string, path: string, captureIndex: (path: string) => Promise<FileIndex>) {
  let confirmed: ConfirmedWorkspace;
  try {
    confirmed = await confirmChangeSet({ store }, original);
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
        const saved = await undos.readIn(db.raw, original, operation, confirmed);
        if (saved === null)
          throw new LeaseError('Conflict');
        const file = saved.application.files.find(file => file.path === path);
        change = saved.changes.find(change => change.path === path);
        if (!file || !change || file.target.kind !== 'Disk')
          throw new LeaseError('Conflict');
        if (file.phase === 'acknowledged')
          return saved;
        if (file.phase !== 'dispatched' || saved.application.status !== 'applying' && saved.application.status !== 'recovery_required') {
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
        await undos.requireRecoveryIn(db.raw, original, operation, confirmed);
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
      let root;
      try {
        root = await realpath(store.workspaceResourceDirectory());
      } catch {
        throw new E('Storage');
      }
      let target;
      try {
        target = await DiskTarget.open(join(root, original.workspaceResource, 'source'), path);
      } catch {
        throw new E('RecoveryRequired');
      }
      let actual;
      try {
        if (change.before !== null) {
          try {
            await target.reconcilePreserved(operation, change.before);
          } catch {
            throw new E('RecoveryRequired');
          }
        }
        if (change.after !== null) {
          try {
            actual = await target.reconcileCreate(operation, change.after);
          } catch {
            throw new E('RecoveryRequired');
          }
        } else {
          let observed;
          try {
            observed = await target.observe();
          } catch {
            throw new E('RecoveryRequired');
          }
          if (change.before === null || observed !== null)
            throw new E('RecoveryRequired');
          actual = null;
        }
      } finally {
        await target[Symbol.asyncDispose]();
      }
      if (index instanceof E)
        throw recoveryError(index);
      try {
        return await confirmDisk(index, db, original, operation, path, change.before, actual, confirmed);
      } catch (cause) {
        throw recoveryError(E.from(cause));
      }
    } catch (cause) {
      throw Flow.original(E.from(cause));
    }
  } finally {
    await db.close();
  }
}
