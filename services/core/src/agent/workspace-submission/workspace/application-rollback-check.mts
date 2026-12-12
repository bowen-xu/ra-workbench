// Original full-plan compensation admission; historical targets/receipts never acquire new identities.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppStore } from '../../../storage/index.mts';
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { ExecutionWorkspaceRequest } from '../../execution-workspace-capture.mts';
import { LeaseError, DiskTarget, ProposalObjects } from '../../workspace.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { IndexFailure } from '../../execution-workspace-capture/index.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { StaticRestorationSource, type RestorationSource } from './restoration-source.mts';
import * as checkpoints from './undo-checkpoint.mts';
import * as applicationCheckpoint from './application-checkpoint.mts';
import { versionEqual } from './disk-mutation.mts';
import { matchesText } from './apply-editor.mts';
import { checkPlan } from './disk-restoration.mts';
import { rollbackProposalRemainder } from './rollback-plan.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export type RollbackStage = 'BeforeEditorCompensation' | 'BeforeDiskCompensation';
export const prepareProposalRollbackWithCheckpoints = (self: WorkspaceSubmissionService, scope: ApplicationScope, request: ExecutionWorkspaceRequest, proofs: readonly checkpoints.UndoCheckpointVersion[]) => checkApplicationRollback(self, scope, request, proofs, 'BeforeEditorCompensation');

export async function rollbackProposalRemainderWithCheckpoints(self: WorkspaceSubmissionService, scope: ApplicationScope, request: ExecutionWorkspaceRequest, proofs: readonly checkpoints.UndoCheckpointVersion[]) {
  const state = await checkApplicationRollback(self, scope, request, proofs, 'BeforeDiskCompensation');
  return state.status === 'rolled_back' ? state : rollbackProposalRemainder(self, scope);
}

async function checkApplicationRollback(self: WorkspaceSubmissionService, scope: ApplicationScope, request: ExecutionWorkspaceRequest, proofs: readonly checkpoints.UndoCheckpointVersion[], stage: RollbackStage) {
  if (request.resourceId !== scope.workspaceResource || request.buffers.length > 20000) {
    throw new LeaseError('Conflict');
  }
  return worker(async () => {
    try {
      return await checkWithSource(self.store, scope, request, proofs, stage, new StaticRestorationSource(self.store.executionWorkspaceSource()));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function checkWithSource<P>(store: AppStore, scope: ApplicationScope, request: ExecutionWorkspaceRequest, proofs: readonly checkpoints.UndoCheckpointVersion[], stage: RollbackStage, reader: RestorationSource<P>) {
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
        try {
          const saved = await applications.readIn(db.raw, scope, confirmed);
          if (saved.status === 'rolled_back')
            return saved;
          if (!['prepared', 'applying', 'recovery_required'].includes(saved.status) || saved.files.some(file => file.phase === 'conflict' || file.target.kind === 'Disk' && request.buffers.some(buffer => buffer.path === file.path))) {
            throw new LeaseError('Conflict');
          }
          const records = await checkpoints.readWith(request, proofs, (workspaceResource, path) => reader.checkpoint(db.raw, workspaceResource, path));
          const proposal = await changeSets.readFileOperationIn(db.raw, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
          let source: string;
          let root: string;
          try {
            source = join(await realpath(store.workspaceResourceDirectory()), scope.workspaceResource, 'source');
            root = await realpath(store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          const objects = await ProposalObjects.open(root);
          try {
            if (saved.files.length !== proposal.changes.length) {
              throw new LeaseError('Conflict');
            }
            for (let i = 0; i < saved.files.length; i++) {
              const file = saved.files[i]!, change = proposal.changes[i]!;
              if (file.path !== change.path)
                throw new LeaseError('Conflict');
              for (const version of [change.before, change.after]) {
                if (version !== null) {
                  let relative: string;
                  try {
                    const row = await db.raw.get(SQL['workspace/application_rollback_check.rs:check_with_source'][0], [version.sha256]);
                    if (typeof row?.relative_path !== 'string')
                      throw new E('Storage');
                    relative = row.relative_path;
                  } catch {
                    throw new E('Storage');
                  }
                  await objects.verifyRegistered(version, relative);
                }
              }
              let target: DiskTarget;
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
                  const restoration = await applications.readEditorRestorationIn(db.raw, scope, file.path, confirmed);
                  const owner = restoration?.expected.session_id ?? file.target.expected.session_id;
                  let version, revision;
                  if (file.phase === 'pending' && restoration === null) {
                    version = change.before;
                    revision = file.target.expected.revision;
                  } else if (file.phase === 'acknowledged' && stage === 'BeforeEditorCompensation' && restoration === null) {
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
                  if (version === null)
                    throw new LeaseError('Conflict');
                  if (buffer.editor.session_id === owner) {
                    if (buffer.editor.revision !== revision)
                      throw new LeaseError('Conflict');
                  } else {
                    const record = records.get(file.path);
                    if (record === undefined)
                      throw new LeaseError('Conflict');
                    if (file.phase === 'acknowledged') {
                      applicationCheckpoint.authorizeRebuilt(record, scope, proposal.binding.request_id, change, file);
                    } else if (file.phase === 'restored') {
                      if (restoration === null)
                        throw new LeaseError('Conflict');
                      applicationCheckpoint.authorizeRestored(record, scope, proposal.binding.request_id, change, restoration);
                    } else if (file.phase !== 'pending')
                      throw new LeaseError('Conflict');
                  }
                  const recorded = change.source;
                  const savedResult = (file.phase === 'acknowledged' || file.phase === 'restored') && versionEqual(change.after, actual);
                  if (actual === null || recorded === null || !matchesText(version, buffer.text) || actual.executable !== version.executable || buffer.expectedDiskSha256 !== actual.sha256 || recorded.resource_id !== `${scope.workspaceResource}/${file.path}` || recorded.revision !== `sha256:${actual.sha256}` && !savedResult) {
                    throw new LeaseError('Conflict');
                  }
                  const index = await reader.index(file.path);
                  try {
                    await index.checkRegistered(db.raw, scope.workspaceResource, file.path, actual);
                  } catch (cause) {
                    if (!(cause instanceof IndexFailure))
                      throw cause;
                    throw cause.map(error => new E('Submission', new WorkspaceSubmissionError('Context', error)));
                  }
                } else {
                  const index = await reader.index(file.path);
                  await checkPlan(index, db.raw, scope.workspaceResource, scope.operation, target, actual, change, file.phase);
                }
              } finally {
                await target[Symbol.asyncDispose]();
              }
            }
          } finally {
            await objects[Symbol.asyncDispose]();
          }
          await applications.requireRecoveryIn(db.raw, scope, confirmed);
          if (saved.files.every(file => file.phase === 'pending' || file.phase === 'restored')) {
            await applications.finishRollbackIn(db.raw, scope, confirmed);
          }
          const result = await applications.readIn(db.raw, scope, confirmed);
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
