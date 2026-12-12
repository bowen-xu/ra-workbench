// Original explicit re-admission after all uncertain Undo effects have operation-specific reconciliation.
import { realpath } from 'node:fs/promises';
import type { WorkspaceIdentity, EditorVersion } from '@research-assistant/agent-core/workspace';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { DocumentCheckpoint } from '../../workspace-checkpoint-contracts.mts';
import type { ExecutionWorkspaceRequest, ExecutionWorkspaceSnapshot } from '../../execution-workspace-capture.mts';
import { LeaseError, ProposalObjects } from '../../workspace.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import type { StoredUndo } from '../../repository/proposal-undos.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace } from '../workspace.mts';
import { workspaceSessionKind } from '../../workspace-scope.mts';
import * as checkpoints from './undo-checkpoint.mts';
import { admit } from './undo-admission.mts';
import { staticSnapshot } from './preflight.mts';
import { versionEqual } from './disk-mutation.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export type UndoPreflightSnapshot = readonly [ExecutionWorkspaceSnapshot, Map<string, DocumentCheckpoint>];
export const resumeProposalUndo = (self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest) => resumeProposalUndoWithCheckpoints(self, original, operation, request, []);

export async function resumeProposalUndoWithCheckpoints(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest, proofs: readonly checkpoints.UndoCheckpointVersion[]) {
  if (request.resourceId !== original.workspaceResource) {
    throw new LeaseError('Conflict');
  }
  return worker(async () => {
    try {
      return await admit(self.store, original, operation, 'Resume', async (db, root, identity) => {
        let records;
        try {
          records = await checkpoints.readIn(db, self.store.workspaceCheckpointSource(), request, proofs);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        return [await staticSnapshot(self.store, db, root, identity, request), records];
      });
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function preflightWithCapture<P>(store: AppStore, tx: Connection, original: ApplicationScope, saved: StoredUndo, capture: (db: Connection, root: string, identity: WorkspaceIdentity) => Promise<UndoPreflightSnapshot>, confirmed: ConfirmedWorkspace) {
  let proposal, root;
  try {
    proposal = await changeSets.readFileOperationIn(tx, original.conversation, original.workspaceResource, original.proposal, confirmed);
    try {
      root = await realpath(store.workspaceResourceDirectory());
    } catch {
      throw new E('Storage');
    }
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const [snapshot, records] = await capture(tx, root, {
    conversation_id: original.conversation,
    turn_id: proposal.binding.turn_id,
    lease_id: proposal.binding.lease_id,
    environment_id: `${workspaceSessionKind(store)}:${original.workspaceResource}`,
  });
  try {
    let contentRoot;
    try {
      contentRoot = await realpath(store.contentDirectory());
    } catch {
      throw new E('Storage');
    }
    const objects = await ProposalObjects.open(contentRoot);
    try {
      const allPending = saved.application.files.length !== 0 && saved.application.files.every(file => file.phase === 'pending');
      const targets = new Map<string, EditorVersion | null>();
      for (const change of saved.changes) {
        for (const version of [change.before, change.after]) {
          if (version !== null) {
            let relative;
            try {
              const row = await tx.get(SQL['workspace/undo_resume.rs:preflight_with_capture'][0], [version.sha256]);
              if (typeof row?.relative_path !== 'string')
                throw new E('Storage');
              relative = row.relative_path;
            } catch {
              throw new E('Storage');
            }
            await objects.verifyRegistered(version, relative);
          }
        }
        const file = saved.application.files.find(file => file.path === change.path);
        if (!file)
          throw new LeaseError('Conflict');
        const version = file.phase === 'pending' ? change.before : file.phase === 'acknowledged' ? change.after : undefined;
        if (version === undefined)
          throw new LeaseError('Conflict');
        const actual = snapshot.manifest.files.find(file => file.file.path === change.path);
        if (!versionEqual(version, actual?.file.version ?? null)) {
          throw new LeaseError('Conflict');
        }
        if (!actual) {
          try {
            await store.checkAbsentWorkspaceFile(root, original.workspaceResource, change.path);
          } catch (cause) {
            throw new WorkspaceSubmissionError('Context', cause);
          }
        }
        if (file.target.kind === 'Disk') {
          if ((actual?.source.editor ?? null) !== null)
            throw new LeaseError('Conflict');
        } else {
          const current = actual?.source.editor;
          if (current === null || current === undefined)
            throw new LeaseError('Conflict');
          const revision = file.phase === 'pending' ? file.target.expected.revision : file.target.result_revision;
          if (revision === null)
            throw new LeaseError('Conflict');
          const sameOwner = current.session_id === file.target.expected.session_id;
          if (sameOwner && current.revision !== revision)
            throw new LeaseError('Conflict');
          if (!sameOwner && !allPending) {
            const record = records.get(file.path);
            if (!record)
              throw new LeaseError('Conflict');
            checkpoints.authorizeRebuilt(record, original, proposal.binding.request_id, saved, file);
          }
        }
        if (file.phase === 'pending') {
          const expected = change.source, current = actual?.source ?? null;
          if (expected === null ? current !== null : current === null || expected.resource_id !== current.resource_id || expected.revision !== current.revision || (expected.editor !== null) !== (current.editor !== null)) {
            throw new LeaseError('Conflict');
          }
        }
        targets.set(file.path, actual?.source.editor ?? null);
      }
      if (saved.application.files.some(file => file.phase === 'pending')) {
        await undos.rebindPendingEditorTargetsIn(tx, original, saved.application.operation_id, targets, confirmed);
      }
    } finally {
      await objects[Symbol.asyncDispose]();
    }
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
}
