// Original interrupted-application compensation. The owned live observation is paired only after durable intent.
import { realpath } from 'node:fs/promises';
import type { AppStore } from '../../../storage/index.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError, ProposalObjects } from '../../workspace.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope, EditorRestoration, StoredApplication } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { matchesText, replacementText, type EditorDispatch, type EditorObservation } from './apply-editor.mts';
import * as checkpoint from './application-checkpoint.mts';
import { readEditorWith, type UndoCheckpointVersion } from './undo-checkpoint.mts';
import { StaticRestorationSource, type RestorationSource } from './restoration-source.mts';

export type EditorRestoreAdmission = {
  kind: 'Dispatch';
  value: EditorDispatch;
} | {
  kind: 'Existing';
  application: StoredApplication;
  restoration: EditorRestoration;
};

export class PreparedEditorRestoration {
  private constructor(readonly value: {
    kind: 'Dispatch';
    text: string;
  } | {
    kind: 'Existing';
    application: StoredApplication;
    restoration: EditorRestoration;
  }) { }
  static dispatch(text: string) {
    return new PreparedEditorRestoration({ kind: 'Dispatch', text });
  }
  static existing(application: StoredApplication, restoration: EditorRestoration) {
    return new PreparedEditorRestoration({
      kind: 'Existing',
      application,
      restoration,
    });
  }
  admit(restoreId: string, current: EditorObservation): EditorRestoreAdmission {
    return this.value.kind === 'Dispatch' ? {
      kind: 'Dispatch',
      value: {
        operation: restoreId,
        expected: current,
        text: this.value.text,
      },
    } : this.value;
  }
}

export function readEditorRestoration(self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, scope);
    const db = await self.store.connection().catch(() => {
      throw new E('Storage');
    });
    try {
      try {
        await db.raw.exec('begin');
      } catch {
        throw new E('Storage');
      }
      try {
        const restoration = await applications.readEditorRestorationIn(db.raw, scope, path, confirmed);
        const saved = await applications.readIn(db.raw, scope, confirmed);
        return [saved, restoration] as const;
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
}
export const prepareEditorRestoration = (self: WorkspaceSubmissionService, scope: ApplicationScope, restoreId: string, current: EditorObservation) => prepareEditorRestorationWithCheckpoint(self, scope, restoreId, current, null);

export async function prepareEditorRestorationWithCheckpoint(self: WorkspaceSubmissionService, scope: ApplicationScope, restoreId: string, current: EditorObservation, proof: UndoCheckpointVersion | null) {
  return worker(async () => {
    try {
      return (await prepareWithSource(self.store, scope, restoreId, current, proof, new StaticRestorationSource(self.store.executionWorkspaceSource()))).admit(restoreId, current);
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export function confirmEditorRestoration(self: WorkspaceSubmissionService, scope: ApplicationScope, restoreId: string, actual: EditorObservation) {
  return worker(async () => {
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
        const proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
        const change = proposal.changes.find(change => change.path === actual.path);
        if (!change || change.before === null || !matchesText(change.before, actual.text)) {
          throw new LeaseError('Conflict');
        }
        await applications.acknowledgeEditorRestoredIn(db.raw, scope, actual.path, restoreId, actual.version, confirmed);
        let saved = await applications.readIn(db.raw, scope, confirmed);
        if (saved.files.every(file => file.phase === 'pending' || file.phase === 'restored')) {
          await applications.finishRollbackIn(db.raw, scope, confirmed);
        }
        saved = await applications.readIn(db.raw, scope, confirmed);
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
    } finally {
      await db.close();
    }
  });
}

export async function prepareWithSource<P>(store: AppStore, scope: ApplicationScope, restoreId: string, current: EditorObservation, proof: UndoCheckpointVersion | null, reader: RestorationSource<P>) {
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
      try {
        let restoration;
        try {
          restoration = await applications.readEditorRestorationIn(db.raw, scope, current.path, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        if (restoration !== null) {
          if (restoration.id !== restoreId) {
            throw Flow.original(new E('Lease', new LeaseError('Conflict')));
          }
          let saved;
          try {
            saved = await applications.readIn(db.raw, scope, confirmed);
          } catch (cause) {
            throw Flow.original(E.from(cause));
          }
          return PreparedEditorRestoration.existing(saved, restoration);
        }
        let text: string;
        try {
          let saved, proposal;
          try {
            saved = await applications.readIn(db.raw, scope, confirmed);
            proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
          } catch (cause) {
            throw Flow.original(E.from(cause));
          }
          const file = saved.files.find(file => file.path === current.path);
          const change = proposal.changes.find(change => change.path === current.path);
          if (!file || !change || file.target.kind !== 'Editor' || file.target.result_revision === null || file.phase !== 'acknowledged' || current.version.session_id === file.target.expected.session_id && current.version.revision !== file.target.result_revision) {
            throw Flow.original(new E('Lease', new LeaseError('Conflict')));
          }
          if (current.version.session_id !== file.target.expected.session_id || proof !== null) {
            if (proof === null)
              throw Flow.original(new E('Lease', new LeaseError('Conflict')));
            const record = await readEditorWith(current, proof, () => reader.checkpoint(db.raw, scope.workspaceResource, current.path));
            try {
              checkpoint.authorizeRebuilt(record, scope, proposal.binding.request_id, change, file);
            } catch (cause) {
              throw Flow.original(E.from(cause));
            }
            await checkpoint.checkEditorDisk(store, db.raw, scope, change, record, reader);
          }
          if (change.after === null || !matchesText(change.after, current.text)) {
            throw Flow.original(new E('Lease', new LeaseError('Conflict')));
          }
          let root: string;
          try {
            root = await realpath(store.contentDirectory());
          } catch {
            throw Flow.original(new E('Storage'));
          }
          let objects: ProposalObjects;
          try {
            objects = await ProposalObjects.open(root);
          } catch (cause) {
            throw Flow.original(E.from(cause));
          }
          try {
            try {
              text = await replacementText(db.raw, objects, {
                ...change,
                before: change.after,
                after: change.before,
              });
            } catch (cause) {
              throw Flow.original(E.from(cause));
            }
          } finally {
            await objects[Symbol.asyncDispose]();
          }
          try {
            await applications.requireRecoveryIn(db.raw, scope, confirmed);
            if ((await applications.beginEditorRestorationIn(db.raw, scope, current.path, restoreId, current.version, confirmed)).kind !== 'Created') {
              throw new E('RecoveryRequired');
            }
          } catch (cause) {
            throw Flow.original(E.from(cause));
          }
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
          await db.raw.exec('commit');
        } catch {
          throw Flow.original(new E('RecoveryRequired'));
        }
        return PreparedEditorRestoration.dispatch(text);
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
  } finally {
    content.release();
  }
}
