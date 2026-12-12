// Original private execution-copy lifecycle. Preparing/restoring a copy grants no model or process permission.
import { mkdir, lstat, realpath } from 'node:fs/promises';
import type { AppStore } from '../../storage/index.mts';
import { WorkspaceSubmissionError, type WorkspaceSubmissionService, type WorkspaceSubmissionReceipt } from '../workspace-submission.mts';
import { confirmBinding } from './scope.mts';
import { confirmAdmitted, workspaceSessionKind } from '../workspace-scope.mts';
import * as executionWorkspaces from '../repository/execution-workspaces.mts';
import type { Binding } from '../repository/execution-workspaces.mts';
import { WorkspaceStore, LeaseError, type WorkspaceLease } from '../workspace.mts';
import { WorkspaceManifestSerde, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import type { ExecutionWorkspaceRequest } from '../execution-workspace-capture.mts';
import { Flow } from '../../ai/structured-resource-validation/flow.mts';
import { OwnedTask } from '../../runtime-plugins/native/owned-task.mts';
import * as consent from './workspace/consent.mts';
import * as preparation from './workspace/preparation.mts';
import * as successorPreparation from './workspace/successor-preparation.mts';

export * as discard from './workspace/discard.mts';
export * as application from './workspace/application.mts';
export * as applicationRollbackCheck from './workspace/application-rollback-check.mts';
export * as applyDisk from './workspace/apply-disk.mts';
export * as restoreEditor from './workspace/restore-editor.mts';
export * as reconcileAdded from './workspace/reconcile-added.mts';
export * as rollbackRemoved from './workspace/rollback-removed.mts';
export * as undoCheckpoint from './workspace/undo-checkpoint.mts';
export * as undoDisk from './workspace/undo-disk.mts';
export * as undoPreview from './workspace/undo-preview.mts';
export * as undoReconcile from './workspace/undo-reconcile.mts';
export * as undoRestoreEditor from './workspace/undo-restore-editor.mts';
export * as undoResume from './workspace/undo-resume.mts';
export * as undoRollback from './workspace/undo-rollback.mts';
export * as undoRollbackPlan from './workspace/undo-rollback-plan.mts';
export * as preparation from './workspace/preparation.mts';
export * as successorPreparation from './workspace/successor-preparation.mts';
export * as undoAdmission from './workspace/undo-admission.mts';
export * as restorationSource from './workspace/restoration-source.mts';
export { scheduleObjectRecovery } from './workspace/publication.mts';
export type { WorkspaceReview } from './workspace/review.mts';
export type { EditorAdmission, EditorDispatch, EditorObservation } from './workspace/apply-editor.mts';
export type { EditorRestoreAdmission } from './workspace/restore-editor.mts';
export type { UndoEditorAdmission } from './workspace/undo-editor.mts';
export type { UndoCheckpointVersion } from './workspace/undo-checkpoint.mts';

export class WorkspaceError extends Error {
  constructor(readonly kind: 'Submission' | 'Binding' | 'Lease' | 'Storage' | 'NotFound' | 'RecoveryRequired', readonly original: unknown = null) {
    super(kind === 'Storage' ? 'execution workspace storage unavailable' : kind === 'NotFound' ? 'execution workspace has not been prepared' : kind === 'RecoveryRequired' ? 'execution workspace requires recovery' : original instanceof Error ? original.message : String(original), { cause: original });
  }
  static from(cause: unknown): WorkspaceError {
    if (cause instanceof WorkspaceError)
      return cause;
    if (cause instanceof WorkspaceSubmissionError) {
      return new WorkspaceError('Submission', cause);
    }
    if (cause instanceof executionWorkspaces.WorkspaceError) {
      return new WorkspaceError('Binding', cause);
    }
    if (cause instanceof LeaseError)
      return new WorkspaceError('Lease', cause);
    throw cause;
  }
}
export { WorkspaceError as Error };
export type { ConfirmedWorkspace } from '../repository/execution-workspaces.mts';
/** Asks the package that provides the resource's kind to confirm the scope of a transaction over a change set — an application, a rollback, an undo or a review. No conversation is named: work already admitted outlives the conversation that asked for it, which may be archived or unbound by then; the transaction then checks Core's own records. The caller asks before its own connection (`../workspace-scope.mts`); the refusal is the repository's own error, which the caller wraps as it wraps its transaction's. */
export const confirmChangeSetOf = (self: {
  readonly store: AppStore;
}, resource: string): Promise<executionWorkspaces.ConfirmedWorkspace> => confirmAdmitted({ store: self.store }, workspaceSessionKind(self.store), resource);
/** The same for a caller that holds an application's scope. */
export const confirmChangeSet = (self: {
  readonly store: AppStore;
}, scope: {
  readonly workspaceResource: string;
}): Promise<executionWorkspaces.ConfirmedWorkspace> => confirmChangeSetOf(self, scope.workspaceResource);

export interface PreparedWorkspace {
  binding: Binding;
  lease: WorkspaceLease;
}
export const bindingEqual = (a: Binding, b: Binding) => a.conversation_id === b.conversation_id && a.request_id === b.request_id && a.turn_id === b.turn_id && a.context_snapshot_id === b.context_snapshot_id && a.resource_id === b.resource_id && a.lease_id === b.lease_id && a.manifest_hash === b.manifest_hash;
export const manifestEqual = (a: WorkspaceManifest, b: WorkspaceManifest) => Buffer.from(WorkspaceManifestSerde.encode(a)).equals(Buffer.from(WorkspaceManifestSerde.encode(b)));

export async function worker<T>(operation: () => Promise<T>): Promise<T> {
  const task = new OwnedTask(async () => {
    try {
      return { Ok: await operation() } as const;
    } catch (cause) {
      try {
        return { Err: WorkspaceError.from(cause) } as const;
      } catch {
        throw cause;
      }
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw new WorkspaceError('Storage');
  }
  if ('Err' in result)
    throw result.Err;
  return result.Ok;
}

export async function open(store: AppStore) {
  const path = store.agentWorkspaceDirectory();
  try {
    await mkdir(path, { recursive: true });
    if ((await lstat(path)).isSymbolicLink())
      throw new WorkspaceError('Storage');
    const canonical = await realpath(path);
    return await WorkspaceStore.open(canonical, () => { });
  } catch (cause) {
    if (cause instanceof LeaseError)
      throw new WorkspaceError('Lease', cause);
    throw new WorkspaceError('Storage');
  }
}

export function restorePreparedNextWorkspace(self: WorkspaceSubmissionService, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string, generation: number, predecessor: string, leaseId: string) {
  return worker(async () => {
    const scope = await confirmBinding(self, receipt);
    let db = await self.store.connection().catch(() => {
      throw new WorkspaceError('Storage');
    });
    let binding: Binding;
    let manifest: WorkspaceManifest;
    try {
      await scope.checkBinding(db.raw);
      [binding, manifest] = await executionWorkspaces.generation.readPrepared(db.raw, receipt.conversation_id, receipt.request_id, generation, predecessor, leaseId);
      if (binding.resource_id !== receipt.resource_id || binding.context_snapshot_id !== contextSnapshotId) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
    } finally {
      await db.close();
    }
    let lease: WorkspaceLease;
    try {
      const copies = await open(self.store);
      try {
        lease = await copies.restore(manifest.identity);
      } finally {
        await copies[Symbol.asyncDispose]();
      }
    } catch {
      throw new WorkspaceError('RecoveryRequired');
    }
    let retained = false;
    try {
      if (!manifestEqual(lease.manifest(), manifest) || (await lease.changes().catch(() => {
        throw new WorkspaceError('RecoveryRequired');
      })).length !== 0) {
        throw new WorkspaceError('RecoveryRequired');
      }
      db = await self.store.connection().catch(() => {
        throw new WorkspaceError('Storage');
      });
      try {
        const [checked] = await executionWorkspaces.generation.readPrepared(db.raw, receipt.conversation_id, receipt.request_id, generation, predecessor, leaseId);
        if (!bindingEqual(checked, binding)) {
          throw new executionWorkspaces.WorkspaceError('Conflict');
        }
      } finally {
        await db.close();
      }
      retained = true;
      return { binding, lease };
    } finally {
      if (!retained)
        await lease[Symbol.asyncDispose]();
    }
  });
}

export function restoreNextWorkspace(self: WorkspaceSubmissionService, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string, generation: number, predecessor: string, leaseId: string) {
  return worker(async () => {
    const scope = await confirmBinding(self, receipt);
    let db = await self.store.connection().catch(() => {
      throw new WorkspaceError('Storage');
    });
    let binding: Binding;
    let manifest: WorkspaceManifest;
    try {
      await scope.checkBinding(db.raw);
      [binding, manifest] = await executionWorkspaces.generation.readApproved(db.raw, receipt.conversation_id, receipt.request_id, generation, predecessor, leaseId, scope);
      if (binding.resource_id !== receipt.resource_id || binding.context_snapshot_id !== contextSnapshotId) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
    } finally {
      await db.close();
    }
    const copies = await open(self.store);
    let lease: WorkspaceLease;
    try {
      lease = await copies.restore(manifest.identity);
    } finally {
      await copies[Symbol.asyncDispose]();
    }
    let retained = false;
    try {
      if (!manifestEqual(lease.manifest(), manifest)) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      db = await self.store.connection().catch(() => {
        throw new WorkspaceError('Storage');
      });
      try {
        await executionWorkspaces.generation.authorize(db.raw, binding, generation, predecessor, manifest, scope);
      } finally {
        await db.close();
      }
      retained = true;
      return { binding, lease };
    } finally {
      if (!retained)
        await lease[Symbol.asyncDispose]();
    }
  });
}

export function recoverNextWorkspace(self: WorkspaceSubmissionService, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string, generation: number, predecessor: string, leaseId: string) {
  return worker(async () => {
    const scope = await confirmBinding(self, receipt);
    const [binding, manifest] = await consent.consentTransaction(self.store, async (tx) => {
      await scope.checkBinding(tx);
      const [binding, manifest] = await executionWorkspaces.generation.readPreparing(tx, receipt.conversation_id, receipt.request_id, generation, predecessor, leaseId);
      if (binding.resource_id !== receipt.resource_id || binding.context_snapshot_id !== contextSnapshotId) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      const checked = await executionWorkspaces.generation.prepareIn(tx, receipt.request_id, receipt.resource_id, generation, predecessor, manifest, scope);
      if (!bindingEqual(checked, binding)) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      return [binding, manifest] as const;
    });
    let lease: WorkspaceLease;
    try {
      const copies = await open(self.store);
      try {
        lease = await copies.restore(manifest.identity);
      } finally {
        await copies[Symbol.asyncDispose]();
      }
    } catch {
      throw new WorkspaceError('RecoveryRequired');
    }
    let retained = false;
    try {
      if (!manifestEqual(lease.manifest(), manifest) || (await lease.changes().catch(() => {
        throw new WorkspaceError('RecoveryRequired');
      })).length !== 0) {
        throw new WorkspaceError('RecoveryRequired');
      }
      try {
        await consent.consentTransaction(self.store, tx => executionWorkspaces.generation.finishIn(tx, generation, predecessor, binding, scope));
      } catch {
        throw new WorkspaceError('RecoveryRequired');
      }
      retained = true;
      return { binding, lease };
    } finally {
      if (!retained)
        await lease[Symbol.asyncDispose]();
    }
  });
}

export async function prepareNextWorkspace(self: WorkspaceSubmissionService, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string, generation: number, predecessor: string, leaseId: string, request: ExecutionWorkspaceRequest) {
  const successor: successorPreparation.Successor = {
    generation,
    predecessor,
    leaseId,
  };
  return worker(async () => {
    const attempt = await successorPreparation.prepare(self.store, receipt, contextSnapshotId, successor, request.resourceId, async (db, root, scope) => {
      try {
        return await self.store.snapshotExecutionWorkspaceIn(db, root, scope, request, () => { });
      } catch (cause) {
        throw Flow.original(new WorkspaceError('Submission', new WorkspaceSubmissionError('Context', cause)));
      }
    });
    if (attempt.kind !== 'Ready') {
      throw new globalThis.Error('static snapshot is infallible');
    }
    return attempt.prepared;
  });
}

export async function prepareWorkspace(self: WorkspaceSubmissionService, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string, request: ExecutionWorkspaceRequest) {
  return worker(async () => {
    const attempt = await preparation.prepare(self.store, receipt, contextSnapshotId, request.resourceId, async (db, root, scope) => {
      try {
        return await self.store.snapshotExecutionWorkspaceIn(db, root, scope, request, () => { });
      } catch (cause) {
        throw Flow.original(new WorkspaceError('Submission', new WorkspaceSubmissionError('Context', cause)));
      }
    });
    if (attempt.kind !== 'Ready') {
      throw new globalThis.Error('static snapshot is infallible');
    }
    return attempt.prepared;
  });
}

export function restoreWorkspace(self: WorkspaceSubmissionService, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string) {
  return worker(async () => {
    const scope = await confirmBinding(self, receipt);
    const db = await self.store.connection().catch(() => {
      throw new WorkspaceError('Storage');
    });
    try {
      await scope.checkBinding(db.raw);
      const saved = await executionWorkspaces.read(db.raw, receipt.conversation_id, receipt.request_id, scope);
      if (!saved)
        throw new WorkspaceError('NotFound');
      const [binding, manifest] = saved;
      if (binding.resource_id !== receipt.resource_id || binding.context_snapshot_id !== contextSnapshotId) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      const copies = await open(self.store);
      let lease: WorkspaceLease;
      try {
        lease = await copies.restore(manifest.identity);
      } finally {
        await copies[Symbol.asyncDispose]();
      }
      if (!manifestEqual(lease.manifest(), manifest)) {
        await lease[Symbol.asyncDispose]();
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      return { binding, lease };
    } finally {
      await db.close();
    }
  });
}
