// Original native editor boundary. Only the live host supplies observations and operation-specific receipts.
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type { EditorVersion, FileChange, FileVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { LeaseError, ProposalObjects } from '../../workspace.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope, StoredApplication } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Error as E, worker, confirmChangeSet } from '../workspace.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export interface EditorObservation {
  path: string;
  version: EditorVersion;
  text: string;
}

export interface EditorDispatch {
  operation: string;
  expected: EditorObservation;
  text: string;
}
export type EditorAdmission = {
  kind: 'Dispatch';
  value: EditorDispatch;
} | {
  kind: 'Existing';
  value: StoredApplication;
};

export function matchesText(version: FileVersion, text: string) {
  const bytes = Buffer.from(text);
  return bytes.length <= 4 * 1024 * 1024 && version.byte_size === BigInt(bytes.length) && version.sha256 === createHash('sha256').update(bytes).digest('hex');
}

export async function replacementText(tx: Connection, objects: ProposalObjects, change: FileChange) {
  const { before, after } = change;
  if (before === null || after === null || before.executable !== after.executable || before.byte_size > 4n * 1024n * 1024n || after.byte_size > 4n * 1024n * 1024n || before.sha256 === after.sha256) {
    throw new LeaseError('Conflict');
  }
  let object: string;
  try {
    const row = await tx.get(SQL['workspace/apply_editor.rs:replacement_text'][0], [after.sha256]);
    if (typeof row?.relative_path !== 'string')
      throw new E('Storage');
    object = row.relative_path;
  } catch {
    throw new E('Storage');
  }
  const bytes = await objects.readRegistered(after, object);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new LeaseError('Conflict');
  }
}

export function deferEditorProposalFile(self: WorkspaceSubmissionService, scope: ApplicationScope, path: string) {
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
        const saved = await applications.readIn(db.raw, scope, confirmed);
        const file = saved.files.find(file => file.path === path);
        if (!file || file.target.kind !== 'Editor')
          throw new LeaseError('Conflict');
        if (file.phase === 'acknowledged')
          return saved;
        if (file.phase !== 'dispatched')
          throw new LeaseError('Conflict');
        await applications.requireRecoveryIn(db.raw, scope, confirmed);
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
    } finally {
      await db.close();
    }
  });
}

export function prepareEditorProposalFile(self: WorkspaceSubmissionService, scope: ApplicationScope, current: EditorObservation): Promise<EditorAdmission> {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, scope);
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
          const saved = await applications.readIn(db.raw, scope, confirmed);
          const file = saved.files.find(file => file.path === current.path);
          if (!file || file.target.kind !== 'Editor')
            throw new LeaseError('Conflict');
          if (file.phase !== 'pending')
            return { kind: 'Existing', value: saved };
          const proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
          const change = proposal.changes.find(change => change.path === current.path);
          if (!change || change.before === null || file.target.expected.session_id !== current.version.session_id || file.target.expected.revision !== current.version.revision || !matchesText(change.before, current.text)) {
            throw new LeaseError('Conflict');
          }
          let root: string;
          try {
            root = await realpath(self.store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          const objects = await ProposalObjects.open(root);
          let text: string;
          try {
            text = await replacementText(db.raw, objects, change);
          } finally {
            await objects[Symbol.asyncDispose]();
          }
          if ((await applications.dispatchIn(db.raw, scope, current.path, confirmed)).kind !== 'NewIntent') {
            throw new E('RecoveryRequired');
          }
          try {
            await db.raw.exec('commit');
          } catch {
            throw new E('RecoveryRequired');
          }
          return { kind: 'Dispatch', value: {
              operation: scope.operation,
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

export function confirmEditorProposalFile(self: WorkspaceSubmissionService, scope: ApplicationScope, actual: EditorObservation) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, scope);
    const db = await self.store.connection().catch(() => {
      throw new E('Storage');
    });
    try {
      const saved = await applications.readIn(db.raw, scope, confirmed);
      const file = saved.files.find(file => file.path === actual.path);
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
          const proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
          const change = proposal.changes.find(change => change.path === actual.path);
          if (!change || change.after === null || !matchesText(change.after, actual.text)) {
            throw new LeaseError('Conflict');
          }
          await applications.acknowledgeIn(db.raw, scope, {
            path: actual.path,
            after: change.after,
            editor: actual.version,
          }, confirmed);
          let result = await applications.readIn(db.raw, scope, confirmed);
          if (result.files.every(file => file.phase === 'acknowledged')) {
            await applications.finishIn(db.raw, scope, confirmed);
          }
          result = await applications.readIn(db.raw, scope, confirmed);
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
            await applications.requireRecoveryIn(db.raw, scope, confirmed);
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
