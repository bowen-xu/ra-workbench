// Original single editor transaction for the prepared inverse plan, with durable historical port receipts.
import { realpath } from 'node:fs/promises';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError, ProposalObjects } from '../../workspace.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import type { StoredUndo } from '../../repository/proposal-undos.mts';
import { Error as E, worker, confirmChangeSet } from '../workspace.mts';
import { matchesText, replacementText, type EditorDispatch, type EditorObservation } from './apply-editor.mts';

export type UndoEditorAdmission = {
  kind: 'Dispatch';
  value: EditorDispatch;
} | {
  kind: 'Existing';
  value: StoredUndo;
};

export function prepareEditorUndo(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, current: EditorObservation): Promise<UndoEditorAdmission> {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
    const content = await self.store.contentRead().catch(() => {
      throw new E('Storage');
    });
    try {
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
          const saved = await undos.readIn(db.raw, original, operation, confirmed);
          if (saved === null)
            throw new LeaseError('Conflict');
          const file = saved.application.files.find(file => file.path === current.path);
          if (!file || file.target.kind !== 'Editor')
            throw new LeaseError('Conflict');
          if (file.phase !== 'pending')
            return { kind: 'Existing', value: saved };
          const change = saved.changes.find(change => change.path === current.path);
          if (!change || change.before === null || file.target.expected.session_id !== current.version.session_id || file.target.expected.revision !== current.version.revision || !matchesText(change.before, current.text)) {
            throw new LeaseError('Conflict');
          }
          let root;
          try {
            root = await realpath(self.store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          const objects = await ProposalObjects.open(root);
          let text;
          try {
            text = await replacementText(db.raw, objects, change);
          } finally {
            await objects[Symbol.asyncDispose]();
          }
          if ((await undos.dispatchIn(db.raw, original, operation, current.path, confirmed)).kind !== 'NewIntent') {
            throw new E('RecoveryRequired');
          }
          try {
            await db.raw.exec('commit');
          } catch {
            throw new E('RecoveryRequired');
          }
          return { kind: 'Dispatch', value: {
              operation,
              expected: current,
              text,
            } };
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
  });
}

export function confirmEditorUndo(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, actual: EditorObservation) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
    const db = await self.store.connection().catch(() => {
      throw new E('Storage');
    });
    try {
      const saved = await undos.readIn(db.raw, original, operation, confirmed);
      if (saved === null)
        throw new LeaseError('Conflict');
      const file = saved.application.files.find(file => file.path === actual.path);
      if (!file || file.target.kind !== 'Editor')
        throw new LeaseError('Conflict');
      const dispatched = file.phase === 'dispatched';
      try {
        try {
          await db.raw.exec('begin immediate');
        } catch {
          throw new E('Storage');
        }
        try {
          let result = await undos.readIn(db.raw, original, operation, confirmed);
          if (result === null)
            throw new LeaseError('Conflict');
          const change = result.changes.find(change => change.path === actual.path);
          if (!change || change.after === null || !matchesText(change.after, actual.text)) {
            throw new LeaseError('Conflict');
          }
          await undos.acknowledgeIn(db.raw, original, operation, {
            path: actual.path,
            after: change.after,
            editor: actual.version,
          }, confirmed);
          result = await undos.readIn(db.raw, original, operation, confirmed);
          if (result === null)
            throw new LeaseError('Conflict');
          if (result.application.files.every(file => file.phase === 'acknowledged')) {
            await undos.finishIn(db.raw, original, operation, confirmed);
          }
          result = await undos.readIn(db.raw, original, operation, confirmed);
          if (result === null)
            throw new LeaseError('Conflict');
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
        if (dispatched) {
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
          throw new E('RecoveryRequired');
        }
        throw cause;
      }
    } finally {
      await db.close();
    }
  });
}
