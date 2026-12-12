// Original compensation of an interrupted Undo; it never changes the original apply record.
import { realpath } from 'node:fs/promises';
import type { AppStore } from '../../../storage/index.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError, ProposalObjects } from '../../workspace.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { matchesText, replacementText, type EditorObservation } from './apply-editor.mts';
import { PreparedEditorRestoration } from './restore-editor.mts';
import * as checkpoint from './undo-checkpoint.mts';
import { StaticRestorationSource, type RestorationSource } from './restoration-source.mts';

export function readUndoEditorRestoration(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, path: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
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
        const saved = await undos.readIn(db.raw, original, operation, confirmed);
        if (saved === null)
          throw new LeaseError('Conflict');
        return [saved, await undos.readEditorRestorationIn(db.raw, original, operation, path, confirmed)] as const;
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
export const prepareUndoEditorRestoration = (self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, restoreId: string, current: EditorObservation) => prepareUndoEditorRestorationWithCheckpoint(self, original, operation, restoreId, current, null);

export async function prepareUndoEditorRestorationWithCheckpoint(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, restoreId: string, current: EditorObservation, proof: checkpoint.UndoCheckpointVersion | null) {
  return worker(async () => {
    try {
      return (await prepareWithSource(self.store, original, operation, restoreId, current, proof, new StaticRestorationSource(self.store.executionWorkspaceSource()))).admit(restoreId, current);
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export function confirmUndoEditorRestoration(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, restoreId: string, actual: EditorObservation) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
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
        let saved = await undos.readIn(db.raw, original, operation, confirmed);
        if (saved === null)
          throw new LeaseError('Conflict');
        const change = saved.changes.find(change => change.path === actual.path);
        if (!change || change.before === null || !matchesText(change.before, actual.text)) {
          throw new LeaseError('Conflict');
        }
        await undos.acknowledgeEditorRestoredIn(db.raw, original, operation, actual.path, restoreId, actual.version, confirmed);
        saved = await undos.readIn(db.raw, original, operation, confirmed);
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
    } finally {
      await db.close();
    }
  });
}

export async function prepareWithSource<P>(store: AppStore, original: ApplicationScope, operation: string, restoreId: string, current: EditorObservation, proof: checkpoint.UndoCheckpointVersion | null, reader: RestorationSource<P>) {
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
      try {
        let saved, restoration;
        try {
          saved = await undos.readIn(db.raw, original, operation, confirmed);
          if (saved === null)
            throw new LeaseError('Conflict');
          restoration = await undos.readEditorRestorationIn(db.raw, original, operation, current.path, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        if (restoration !== null) {
          if (restoration.id !== restoreId) {
            throw Flow.original(new E('Lease', new LeaseError('Conflict')));
          }
          return PreparedEditorRestoration.existing(saved.application, restoration);
        }
        let text;
        try {
          const file = saved.application.files.find(file => file.path === current.path);
          if (!file || file.target.kind !== 'Editor' || file.target.result_revision === null || file.phase !== 'acknowledged' || file.target.expected.session_id === current.version.session_id && file.target.result_revision !== current.version.revision) {
            throw new LeaseError('Conflict');
          }
          if (file.target.expected.session_id !== current.version.session_id || proof !== null) {
            if (proof === null)
              throw new LeaseError('Conflict');
            const record = await checkpoint.readEditorWith(current, proof, () => reader.checkpoint(db.raw, original.workspaceResource, current.path));
            const proposal = await changeSets.readFileOperationIn(db.raw, original.conversation, original.workspaceResource, original.proposal, confirmed);
            checkpoint.authorizeRebuilt(record, original, proposal.binding.request_id, saved, file);
            await checkpoint.checkEditorDisk(store, db.raw, original, saved, file, record, reader);
          }
          const change = saved.changes.find(change => change.path === current.path);
          if (!change || change.after === null || !matchesText(change.after, current.text)) {
            throw new LeaseError('Conflict');
          }
          let root;
          try {
            root = await realpath(store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          const objects = await ProposalObjects.open(root);
          try {
            text = await replacementText(db.raw, objects, {
              ...change,
              before: change.after,
              after: change.before,
            });
          } finally {
            await objects[Symbol.asyncDispose]();
          }
          if ((await undos.beginEditorRestorationIn(db.raw, original, operation, current.path, restoreId, current.version, confirmed)).kind !== 'Created') {
            throw new E('RecoveryRequired');
          }
        } catch (cause) {
          if (cause instanceof Flow) {
            if (cause.kind === 'need') {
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
          throw Flow.original(E.from(cause));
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
