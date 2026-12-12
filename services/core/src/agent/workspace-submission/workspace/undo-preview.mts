// Original fresh inverse inventory: preview conveys no write/admission authority.
import { realpath } from 'node:fs/promises';
import type { FileChange, WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { ExecutionWorkspaceRequest, ExecutionWorkspaceSnapshot } from '../../execution-workspace-capture.mts';
import { LeaseError, ProposalObjects } from '../../workspace.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { workspaceSessionKind } from '../../workspace-scope.mts';
import { staticSnapshot } from './preflight.mts';
import { replacementText } from './apply-editor.mts';
import { versionEqual } from './disk-mutation.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export function previewProposalUndo(self: WorkspaceSubmissionService, scope: ApplicationScope, request: ExecutionWorkspaceRequest) {
  if (request.resourceId !== scope.workspaceResource) {
    throw new LeaseError('Conflict');
  }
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
          await db.raw.exec('begin');
        } catch {
          throw new E('Storage');
        }
        try {
          return await previewIn(self.store, db.raw, scope, request, confirmed);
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

export async function previewIn(store: AppStore, tx: Connection, scope: ApplicationScope, request: ExecutionWorkspaceRequest, confirmed: ConfirmedWorkspace) {
  try {
    return await previewWithCapture(store, tx, scope, request.resourceId, (db, root, identity) => staticSnapshot(store, db, root, identity, request), confirmed);
  } catch (cause) {
    if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
      throw cause.intoStatic();
    }
    throw cause;
  }
}

export async function previewWithCapture<P>(store: AppStore, tx: Connection, scope: ApplicationScope, workspaceResource: string, capture: (db: Connection, root: string, identity: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>, confirmed: ConfirmedWorkspace): Promise<FileChange[]> {
  let applied;
  let proposal;
  let root;
  try {
    if (workspaceResource !== scope.workspaceResource)
      throw new LeaseError('Conflict');
    applied = await applications.readIn(tx, scope, confirmed);
    proposal = await changeSets.readFileOperationIn(tx, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
    if (applied.status !== 'applied' || proposal.status !== 'applied' || applied.files.some(file => file.phase !== 'acknowledged')) {
      throw new LeaseError('Conflict');
    }
    try {
      root = await realpath(store.workspaceResourceDirectory());
    } catch {
      throw new E('Storage');
    }
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const current = await capture(tx, root, {
    conversation_id: scope.conversation,
    turn_id: proposal.binding.turn_id,
    lease_id: proposal.binding.lease_id,
    environment_id: `${workspaceSessionKind(store)}:${scope.workspaceResource}`,
  });
  try {
    const sources = new Map(current.manifest.files.map(file => [file.file.path, file]));
    let contentRoot;
    try {
      contentRoot = await realpath(store.contentDirectory());
    } catch {
      throw new E('Storage');
    }
    const objects = await ProposalObjects.open(contentRoot);
    try {
      const inverse: FileChange[] = [];
      for (const change of proposal.changes) {
        const actual = sources.get(change.path);
        if (!versionEqual(change.after, actual?.file.version ?? null)) {
          throw new LeaseError('Conflict');
        }
        const target = applied.files.find(file => file.path === change.path);
        if (!target || target.target.kind === 'Editor' && (actual?.source.editor ?? null) === null) {
          throw new LeaseError('Conflict');
        }
        if (change.after === null) {
          try {
            await store.checkAbsentWorkspaceFile(root, scope.workspaceResource, change.path);
          } catch (cause) {
            throw new WorkspaceSubmissionError('Context', cause);
          }
        }
        for (const version of [change.before, change.after]) {
          if (version !== null) {
            let path;
            try {
              const row = await tx.get(SQL['workspace/undo_preview.rs:preview_with_capture'][0], [version.sha256]);
              if (typeof row?.relative_path !== 'string')
                throw new E('Storage');
              path = row.relative_path;
            } catch {
              throw new E('Storage');
            }
            await objects.verifyRegistered(version, path);
          }
        }
        const reversed: FileChange = {
          path: change.path,
          before: change.after,
          after: change.before,
          source: actual?.source ?? null,
          kind: change.kind === 'added' ? 'deleted' : change.kind === 'deleted' ? 'added' : 'modified',
        };
        if ((actual?.source.editor ?? null) !== null) {
          await replacementText(tx, objects, reversed);
        }
        inverse.push(reversed);
      }
      return inverse;
    } finally {
      await objects[Symbol.asyncDispose]();
    }
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
}
