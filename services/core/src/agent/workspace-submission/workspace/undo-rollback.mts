// Original single inverse disk compensation; completed Undo never grants a redo.
import type { AppStore } from '../../../storage/index.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError } from '../../workspace.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { recoveryError } from './apply-disk.mts';
import { restore } from './disk-restoration.mts';

export async function rollbackDiskUndoFile(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, path: string) {
  return worker(async () => {
    try {
      return await rollbackWithIndex(self.store, original, operation, path, async () => FileIndex.original(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function rollbackWithIndex<P>(store: AppStore, original: ApplicationScope, operation: string, path: string, captureIndex: (path: string) => Promise<FileIndex>) {
  let confirmed: ConfirmedWorkspace;
  try {
    confirmed = await confirmChangeSet({ store }, original);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const content = await store.contentRead().catch(() => {
    throw Flow.original(new E('Storage'));
  });
  try {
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
          if (!file || file.target.kind !== 'Disk')
            throw new LeaseError('Conflict');
          if (file.phase === 'restored')
            return saved;
          if (saved.application.status !== 'applying' && saved.application.status !== 'recovery_required' || file.phase !== 'dispatched' && file.phase !== 'acknowledged') {
            throw new LeaseError('Conflict');
          }
          change = saved.changes.find(change => change.path === path);
          if (!change)
            throw new LeaseError('Conflict');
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
        const restored = await restore(store, db.raw, original.workspaceResource, operation, change, index);
        try {
          await db.raw.exec('begin immediate');
        } catch {
          throw new E('Storage');
        }
        try {
          await restored.updateIndex(db.raw, original.workspaceResource, path);
          await undos.acknowledgeDiskRestoredIn(db.raw, original, operation, path, restored.actual, confirmed);
          let saved = await undos.readIn(db.raw, original, operation, confirmed);
          if (saved === null)
            throw new LeaseError('Conflict');
          if (saved.application.files.every(file => file.phase === 'pending' || file.phase === 'restored')) {
            await undos.finishRollbackIn(db.raw, original, operation, confirmed);
          }
          saved = await undos.readIn(db.raw, original, operation, confirmed);
          if (saved === null)
            throw new LeaseError('Conflict');
          try {
            await db.raw.exec('commit');
          } catch {
            throw new E('RecoveryRequired');
          }
          return saved;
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
  } finally {
    content.release();
  }
}
