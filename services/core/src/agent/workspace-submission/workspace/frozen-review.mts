// Admitted file-operation provenance can survive chat removal; it never grants first application authority.
import { realpath } from 'node:fs/promises';
import type { Connection } from '../../../storage/connection.mts';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import * as changeSets from '../../repository/change-sets.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import { LeaseError, ProposalObjects } from '../../workspace.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSetOf } from '../workspace.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export async function readFrozen(db: Connection, conversation: string, workspaceResource: string, proposal: string, confirmed: ConfirmedWorkspace) {
  try {
    return await changeSets.readIn(db, conversation, workspaceResource, proposal, confirmed);
  } catch (cause) {
    if (cause instanceof executionWorkspaces.WorkspaceError && cause.code === 'Denied') {
      return changeSets.readFileOperationIn(db, conversation, workspaceResource, proposal, confirmed);
    }
    throw cause;
  }
}

export function rejectProposal(self: WorkspaceSubmissionService, conversation: string, workspaceResource: string, proposal: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSetOf({ store: self.store }, workspaceResource);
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
        const frozen = await changeSets.rejectIn(db.raw, conversation, workspaceResource, proposal, confirmed);
        try {
          await db.raw.exec('commit');
        } catch {
          throw new E('RecoveryRequired');
        }
        return frozen;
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

export function reviewProposal(self: WorkspaceSubmissionService, conversation: string, workspaceResource: string, proposal: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSetOf({ store: self.store }, workspaceResource);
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
        return await readFrozen(db.raw, conversation, workspaceResource, proposal, confirmed);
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

export function reviewProposalFile(self: WorkspaceSubmissionService, conversation: string, workspaceResource: string, proposal: string, path: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSetOf({ store: self.store }, workspaceResource);
    const content = await self.store.contentRead().catch(() => {
      throw new E('Storage');
    });
    try {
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
          const frozen = await readFrozen(db.raw, conversation, workspaceResource, proposal, confirmed);
          const change = frozen.changes.find(change => change.path === path);
          if (!change)
            throw new LeaseError('Conflict');
          let root: string;
          try {
            root = await realpath(self.store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          const objects = await ProposalObjects.open(root);
          try {
            const read = async (version: FileVersion) => {
              let row;
              try {
                row = await db.raw.get(SQL['workspace/frozen_review.rs:review_proposal_file'][0], [version.sha256]);
                if (!row)
                  throw new globalThis.Error('QueryReturnedNoRows');
              } catch {
                throw new E('Storage');
              }
              return objects.reviewRegistered(version, String(row.relative_path));
            };
            return {
              change,
              before: change.before === null ? null : await read(change.before),
              after: change.after === null ? null : await read(change.after),
            };
          } finally {
            await objects[Symbol.asyncDispose]();
          }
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
