// Original inverse disk plan: its own operation identity, durable dispatch and exact journal ACK.
import type { AppStore } from '../../../storage/index.mts';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError } from '../../workspace.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { prepareWithIndex, updateIndexWithSource, type PreparedDiskChange } from './disk-mutation.mts';
import { recoveryError } from './apply-disk.mts';

export async function applyDiskUndoFile(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, path: string) {
  return worker(async () => {
    try {
      return await applyWithIndex(self.store, original, operation, path, async () => FileIndex.original(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function applyWithIndex<P>(store: AppStore, original: ApplicationScope, operation: string, path: string, captureIndex: (path: string) => Promise<FileIndex>) {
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
      let mutation: PreparedDiskChange | undefined;
      try {
        let saved, change;
        try {
          saved = await undos.readIn(db.raw, original, operation, confirmed);
          if (saved === null)
            throw new LeaseError('Conflict');
          const file = saved.application.files.find(file => file.path === path);
          if (!file || file.target.kind !== 'Disk')
            throw new LeaseError('Conflict');
          if (file.phase !== 'pending')
            return saved;
          change = saved.changes.find(change => change.path === path);
          if (!change)
            throw new LeaseError('Conflict');
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        try {
          mutation = await prepareWithIndex(store, db.raw, original.workspaceResource, change, captureIndex);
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
          }
          throw cause;
        }
        try {
          if ((await undos.dispatchIn(db.raw, original, operation, path, confirmed)).kind !== 'NewIntent') {
            throw new E('RecoveryRequired');
          }
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        try {
          await db.raw.exec('commit');
        } catch {
          throw Flow.original(new E('RecoveryRequired'));
        }
        try {
          const index = mutation.index();
          const actual = await mutation.execute(operation);
          mutation = undefined;
          return await confirmDisk(index, db, original, operation, path, change.before, actual, confirmed);
        } catch (cause) {
          if (db.raw.inTransaction) {
            try {
              await db.raw.exec('rollback');
            } catch { }
          }
          try {
            await db.raw.exec('begin immediate');
            await undos.requireRecoveryIn(db.raw, original, operation, confirmed);
            await db.raw.exec('commit');
          } catch {
            if (db.raw.inTransaction) {
              try {
                await db.raw.exec('rollback');
              } catch { }
            }
          }
          throw Flow.original(recoveryError(E.from(cause)));
        }
      } finally {
        if (mutation)
          await mutation.close();
        if (db.raw.inTransaction) {
          try {
            await db.raw.exec('rollback');
          } catch { }
        }
      }
    } finally {
      await db.close();
    }
  } finally {
    content.release();
  }
}

export async function confirmDisk(index: FileIndex, db: DatabaseGuard, original: ApplicationScope, operation: string, path: string, before: FileVersion | null, actual: FileVersion | null, confirmed: ConfirmedWorkspace) {
  try {
    await db.raw.exec('begin immediate');
  } catch {
    throw new E('Storage');
  }
  try {
    await updateIndexWithSource(index, db.raw, original.workspaceResource, path, before, actual);
    await undos.acknowledgeIn(db.raw, original, operation, {
      path,
      after: actual,
      editor: null,
    }, confirmed);
    let saved = await undos.readIn(db.raw, original, operation, confirmed);
    if (saved === null)
      throw new LeaseError('Conflict');
    if (saved.application.files.every(file => file.phase === 'acknowledged')) {
      await undos.finishIn(db.raw, original, operation, confirmed);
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
}
