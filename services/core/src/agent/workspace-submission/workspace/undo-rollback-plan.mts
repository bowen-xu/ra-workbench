// Original full-plan Undo compensation admission. Only confirmed editor restoration permits remaining disk rollback.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppStore } from '../../../storage/index.mts';
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { ExecutionWorkspaceRequest } from '../../execution-workspace-capture.mts';
import { LeaseError, DiskTarget, ProposalObjects } from '../../workspace.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { IndexFailure } from '../../execution-workspace-capture/index.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { StaticRestorationSource, type RestorationSource } from './restoration-source.mts';
import * as checkpoints from './undo-checkpoint.mts';
import { versionEqual } from './disk-mutation.mts';
import { matchesText } from './apply-editor.mts';
import { checkPlan } from './disk-restoration.mts';
import { rollbackDiskUndoFile } from './undo-rollback.mts';
import { readProposalUndo } from './undo-preparation.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export interface UndoRollbackCheck {
  original: ApplicationScope;
  operation: string;
  allowEditorEffects: boolean;
  checkpoints: readonly checkpoints.UndoCheckpointVersion[];
}
export const rollbackDiskProposalUndo = (self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest) => rollbackDiskProposalUndoWithCheckpoints(self, original, operation, request, []);

export async function rollbackDiskProposalUndoWithCheckpoints(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest, proofs: readonly checkpoints.UndoCheckpointVersion[]) {
  const saved = await checkUndoRollback(self, original, operation, request, false, proofs);
  if (saved.application.status === 'rolled_back')
    return saved;
  let latest = saved.application;
  for (const file of [...saved.application.files].reverse()) {
    if (file.phase === 'pending' || file.phase === 'restored')
      continue;
    latest = (await rollbackDiskUndoFile(self, original, operation, file.path)).application;
  }
  if (latest.status !== 'rolled_back')
    throw new E('RecoveryRequired');
  const result = await readProposalUndo(self, original, operation);
  if (result === null)
    throw new LeaseError('Conflict');
  return result;
}
export const prepareProposalUndoRollback = (self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest) => prepareProposalUndoRollbackWithCheckpoints(self, original, operation, request, []);
export const prepareProposalUndoRollbackWithCheckpoints = (self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest, proofs: readonly checkpoints.UndoCheckpointVersion[]) => checkUndoRollback(self, original, operation, request, true, proofs);

async function checkUndoRollback(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest, allowEditorEffects: boolean, proofs: readonly checkpoints.UndoCheckpointVersion[]) {
  if (request.resourceId !== original.workspaceResource) {
    throw new LeaseError('Conflict');
  }
  const input: UndoRollbackCheck = {
    original,
    operation,
    allowEditorEffects,
    checkpoints: proofs,
  };
  return worker(async () => {
    try {
      return await checkWithSource(self.store, request, input, new StaticRestorationSource(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function checkWithSource<P>(store: AppStore, request: ExecutionWorkspaceRequest, input: UndoRollbackCheck, reader: RestorationSource<P>) {
  const { original, operation, allowEditorEffects } = input;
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
        try {
          const saved = await undos.readIn(db.raw, original, operation, confirmed);
          if (saved === null)
            throw new LeaseError('Conflict');
          if (saved.application.status === 'rolled_back')
            return saved;
          if (!['applying', 'recovery_required'].includes(saved.application.status) || saved.application.files.some(file => file.phase === 'conflict' || file.target.kind === 'Disk' && request.buffers.some(buffer => buffer.path === file.path))) {
            throw new LeaseError('Conflict');
          }
          const records = await checkpoints.readWith(request, input.checkpoints, (workspaceResource, path) => reader.checkpoint(db.raw, workspaceResource, path));
          const proposal = await changeSets.readFileOperationIn(db.raw, original.conversation, original.workspaceResource, original.proposal, confirmed);
          let source, root;
          try {
            source = join(await realpath(store.workspaceResourceDirectory()), original.workspaceResource, 'source');
            root = await realpath(store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          const objects = await ProposalObjects.open(root);
          try {
            for (let i = 0; i < Math.min(saved.application.files.length, saved.changes.length); i++) {
              const file = saved.application.files[i]!, change = saved.changes[i]!;
              for (const version of [change.before, change.after]) {
                if (version !== null) {
                  let relative;
                  try {
                    const row = await db.raw.get(SQL['workspace/undo_rollback_plan.rs:check_with_source'][0], [version.sha256]);
                    if (typeof row?.relative_path !== 'string')
                      throw new E('Storage');
                    relative = row.relative_path;
                  } catch {
                    throw new E('Storage');
                  }
                  await objects.verifyRegistered(version, relative);
                }
              }
              if (file.path !== change.path)
                throw new LeaseError('Conflict');
              let target;
              try {
                target = await DiskTarget.open(source, file.path);
              } catch {
                throw new E('RecoveryRequired');
              }
              try {
                let actual;
                try {
                  actual = await target.observe();
                } catch {
                  throw new E('RecoveryRequired');
                }
                if (file.target.kind === 'Editor') {
                  const buffers = request.buffers.filter(buffer => buffer.path === file.path);
                  if (buffers.length !== 1)
                    throw new LeaseError('Conflict');
                  const buffer = buffers[0]!;
                  const restoration = await undos.readEditorRestorationIn(db.raw, original, operation, file.path, confirmed);
                  const owner = restoration?.expected.session_id ?? file.target.expected.session_id;
                  let version, revision;
                  if (file.phase === 'pending' && restoration === null) {
                    version = change.before;
                    revision = file.target.expected.revision;
                  } else if (file.phase === 'acknowledged' && allowEditorEffects && restoration === null) {
                    version = change.after;
                    revision = file.target.result_revision;
                    if (revision === null)
                      throw new LeaseError('Conflict');
                  } else if (file.phase === 'restored') {
                    version = change.before;
                    revision = restoration?.result_revision;
                    if (revision === null || revision === undefined)
                      throw new LeaseError('Conflict');
                  } else {
                    throw new LeaseError('Conflict');
                  }
                  const recorded = change.source;
                  if (version === null || actual === null || recorded === null) {
                    throw new LeaseError('Conflict');
                  }
                  const savedInverse = (file.phase === 'acknowledged' || file.phase === 'restored') && versionEqual(change.after, actual);
                  if (buffer.editor.session_id === owner) {
                    if (buffer.editor.revision !== revision)
                      throw new LeaseError('Conflict');
                  } else {
                    const record = records.get(file.path);
                    if (!record)
                      throw new LeaseError('Conflict');
                    if (file.phase === 'restored') {
                      if (restoration === null)
                        throw new LeaseError('Conflict');
                      checkpoints.authorizeRestored(record, original, proposal.binding.request_id, saved, file, restoration);
                    } else {
                      checkpoints.authorizeRebuilt(record, original, proposal.binding.request_id, saved, file);
                    }
                  }
                  if (!matchesText(version, buffer.text) || actual.executable !== version.executable || buffer.expectedDiskSha256 !== actual.sha256 || recorded.revision !== `sha256:${actual.sha256}` && !savedInverse || recorded.resource_id !== `${original.workspaceResource}/${file.path}`) {
                    throw new LeaseError('Conflict');
                  }
                  const index = await reader.index(file.path);
                  try {
                    await index.checkRegistered(db.raw, original.workspaceResource, file.path, actual);
                  } catch (cause) {
                    if (!(cause instanceof IndexFailure))
                      throw cause;
                    throw cause.map(error => new E('Submission', new WorkspaceSubmissionError('Context', error)));
                  }
                } else {
                  const index = await reader.index(file.path);
                  await checkPlan(index, db.raw, original.workspaceResource, operation, target, actual, change, file.phase);
                }
              } finally {
                await target[Symbol.asyncDispose]();
              }
            }
          } finally {
            await objects[Symbol.asyncDispose]();
          }
          await undos.requireRecoveryIn(db.raw, original, operation, confirmed);
          if (saved.application.files.every(file => file.phase === 'pending' || file.phase === 'restored')) {
            await undos.finishRollbackIn(db.raw, original, operation, confirmed);
          }
          const result = await undos.readIn(db.raw, original, operation, confirmed);
          if (result === null)
            throw new LeaseError('Conflict');
          try {
            await db.raw.exec('commit');
          } catch {
            throw new E('RecoveryRequired');
          }
          return result;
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
