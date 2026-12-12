// Original workspace/apply_disk.rs: committed dispatch is never replayed after uncertain I/O.
import type { AppStore } from '../../../storage/index.mts';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { WorkspaceSubmissionError, WorkspaceNativeError } from '../../workspace-submission.mts';
import { NativeHostError, SaveOutcome } from '../../../runtime-plugins/native/diagnostics.mts';
import { FileIndex } from '../../execution-workspace-capture/index.mts';
import { LeaseError } from '../../workspace.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { prepareWithIndex, updateIndexWithSource, type PreparedDiskChange } from './disk-mutation.mts';

export const applyAddedProposalFile = (self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) => applyDiskFile(self, scope, path, true);
export const applyDiskProposalFile = (self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) => applyDiskFile(self, scope, path, false);

async function applyDiskFile(self: WorkspaceSubmissionService, scope: ApplicationScope, path: string, addedOnly: boolean) {
  return worker(async () => {
    try {
      return await applyWithIndex(self.store, scope, path, addedOnly, async () => FileIndex.original(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function applyWithIndex<P>(store: AppStore, scope: ApplicationScope, path: string, addedOnly: boolean, captureIndex: (path: string) => Promise<FileIndex>) {
  let confirmed: ConfirmedWorkspace;
  try {
    confirmed = await confirmChangeSet({ store }, scope);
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
        let saved;
        try {
          saved = await applications.readIn(db.raw, scope, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        const file = saved.files.find(file => file.path === path);
        if (!file || file.target.kind !== 'Disk') {
          throw Flow.original(new E('Lease', new LeaseError('Conflict')));
        }
        if (file.phase !== 'pending')
          return saved;
        let proposal;
        try {
          proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        const change = proposal.changes.find(change => change.path === path);
        if (!change || addedOnly && change.before !== null) {
          throw Flow.original(new E('Lease', new LeaseError('Conflict')));
        }
        try {
          mutation = await prepareWithIndex(store, db.raw, scope.workspaceResource, change, captureIndex);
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
        let admission;
        try {
          admission = await applications.dispatchIn(db.raw, scope, path, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        if (admission.kind !== 'NewIntent')
          throw Flow.original(new E('RecoveryRequired'));
        try {
          await db.raw.exec('commit');
        } catch {
          throw Flow.original(new E('RecoveryRequired'));
        }
        try {
          const index = mutation.index();
          const actual = await mutation.execute(scope.operation);
          mutation = undefined;
          return await confirmDisk(index, db, scope, path, change.before, actual, confirmed);
        } catch (cause) {
          if (db.raw.inTransaction) {
            try {
              await db.raw.exec('rollback');
            } catch { }
          }
          try {
            await db.raw.exec('begin immediate');
            await applications.requireRecoveryIn(db.raw, scope, confirmed);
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

export async function confirmDisk(index: FileIndex, db: DatabaseGuard, scope: ApplicationScope, path: string, before: FileVersion | null, actual: FileVersion | null, confirmed: ConfirmedWorkspace) {
  try {
    await db.raw.exec('begin immediate');
  } catch {
    throw new E('Storage');
  }
  try {
    await updateIndexWithSource(index, db.raw, scope.workspaceResource, path, before, actual);
    await applications.acknowledgeIn(db.raw, scope, {
      path,
      after: actual,
      editor: null,
    }, confirmed);
    let saved = await applications.readIn(db.raw, scope, confirmed);
    if (saved.files.every(file => file.phase === 'acknowledged')) {
      await applications.finishIn(db.raw, scope, confirmed);
    }
    saved = await applications.readIn(db.raw, scope, confirmed);
    try {
      await db.raw.exec('commit');
    } catch {
      throw new E('RecoveryRequired');
    }
    return saved;
  } catch (cause) {
    if (db.raw.inTransaction) {
      try {
        await db.raw.exec('rollback');
      } catch { }
    }
    throw E.from(cause);
  }
}

export function recoveryError(cause: E) {
  if (cause.kind === 'Submission' && cause.original instanceof WorkspaceSubmissionError && cause.original.kind === 'Native' && cause.original.original instanceof WorkspaceNativeError && cause.original.original.original instanceof NativeHostError) {
    cause.original.original.original.saveOutcome = SaveOutcome.Unknown;
    return cause;
  }
  return new E('RecoveryRequired');
}
