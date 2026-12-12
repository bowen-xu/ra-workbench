// Read authority never reactivates command consent or acquires a second owner for an owned lease.
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { checkBinding, type WorkspaceSubmissionService, type WorkspaceSubmissionReceipt } from '../../workspace-submission.mts';
import { confirmBinding, confirmScope, type ConfirmedScope } from '../scope.mts';
import type { ConfirmedWorkspace } from '../../repository/execution-workspaces.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import type { Binding } from '../../repository/execution-workspaces.mts';
import type { WorkspaceLease, ChangeContent } from '../../workspace.mts';
import { FileVersionSerde, type FileChange, type FileVersion, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import { Error as E, worker, open, manifestEqual, type PreparedWorkspace } from '../workspace.mts';

export interface WorkspaceReview {
  binding: Binding;
  baseline: WorkspaceManifest;
  changes: FileChange[];
}
const equal = (a: FileVersion | null, b: FileVersion | null) => a === null || b === null ? a === b : Buffer.from(FileVersionSerde.encode(a)).equals(Buffer.from(FileVersionSerde.encode(b)));

async function readTransaction<T>(self: WorkspaceSubmissionService, run: (db: Connection) => Promise<T>) {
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
      return await run(db.raw);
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
}

export function reviewWorkspaceBinding(self: WorkspaceSubmissionService, binding: Binding) {
  return worker(async () => {
    const scope = await confirmBinding(self, binding);
    return readTransaction(self, async (db) => {
      const prepared = await restoreReviewBinding(scope, self.store, db, binding);
      try {
        return {
          binding: prepared.binding,
          baseline: structuredClone(prepared.lease.manifest()),
          changes: await prepared.lease.changes(),
        };
      } finally {
        await prepared.lease[Symbol.asyncDispose]();
      }
    });
  });
}

export async function reviewOwnedWorkspaceBinding(scope: ConfirmedWorkspace, db: Connection, binding: Binding, lease: WorkspaceLease): Promise<WorkspaceReview> {
  await checkBinding(db, binding.conversation_id, binding.resource_id);
  const baseline = await executionWorkspaces.readBindingForReview(db, binding, scope);
  if (!manifestEqual(lease.manifest(), baseline)) {
    throw new executionWorkspaces.WorkspaceError('Conflict');
  }
  return {
    binding: structuredClone(binding),
    baseline,
    changes: await lease.changes(),
  };
}

export async function readOwnedWorkspaceChangeBinding(scope: ConfirmedWorkspace, db: Connection, binding: Binding, lease: WorkspaceLease, expected: FileChange): Promise<ChangeContent> {
  const review = await reviewOwnedWorkspaceBinding(scope, db, binding, lease);
  const change = review.changes.find(change => change.path === expected.path && equal(change.before, expected.before) && equal(change.after, expected.after));
  if (!change)
    throw new executionWorkspaces.WorkspaceError('Conflict');
  return lease.changeContent(change);
}

export function reviewWorkspace(self: WorkspaceSubmissionService, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string) {
  return worker(async () => {
    const scope = await confirmBinding(self, receipt);
    return readTransaction(self, async (db) => {
      const prepared = await restoreReview(scope, self.store, db, receipt, contextSnapshotId);
      try {
        return {
          binding: prepared.binding,
          baseline: structuredClone(prepared.lease.manifest()),
          changes: await prepared.lease.changes(),
        };
      } finally {
        await prepared.lease[Symbol.asyncDispose]();
      }
    });
  });
}

export async function restoreReview(scope: ConfirmedScope, store: AppStore, db: Connection, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string): Promise<PreparedWorkspace> {
  const [binding, baseline] = await reviewBinding(scope, db, receipt, contextSnapshotId);
  const copies = await open(store);
  try {
    const lease = await copies.restore(baseline.identity);
    if (!manifestEqual(lease.manifest(), baseline)) {
      await lease[Symbol.asyncDispose]();
      throw new executionWorkspaces.WorkspaceError('Conflict');
    }
    return { binding, lease };
  } finally {
    await copies[Symbol.asyncDispose]();
  }
}

export async function restoreReviewBinding(scope: ConfirmedScope, store: AppStore, db: Connection, binding: Binding): Promise<PreparedWorkspace> {
  await scope.checkBinding(db);
  const baseline = await executionWorkspaces.readBindingForReview(db, binding, scope);
  const copies = await open(store);
  try {
    const lease = await copies.restore(baseline.identity);
    if (!manifestEqual(lease.manifest(), baseline)) {
      await lease[Symbol.asyncDispose]();
      throw new executionWorkspaces.WorkspaceError('Conflict');
    }
    return { binding: structuredClone(binding), lease };
  } finally {
    await copies[Symbol.asyncDispose]();
  }
}

async function reviewBinding(scope: ConfirmedScope, db: Connection, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string): Promise<[Binding, WorkspaceManifest]> {
  await scope.checkBinding(db);
  const saved = await executionWorkspaces.readForReview(db, receipt.conversation_id, receipt.request_id, scope);
  if (!saved)
    throw new executionWorkspaces.WorkspaceError('Conflict');
  const [binding, baseline] = saved;
  if (binding.resource_id !== receipt.resource_id || binding.context_snapshot_id !== contextSnapshotId) {
    throw new executionWorkspaces.WorkspaceError('Conflict');
  }
  return [binding, baseline];
}

export function reviewWorkspaceChange(self: WorkspaceSubmissionService, binding: Binding, path: string, before: FileVersion | null, after: FileVersion | null) {
  return worker(async () => {
    const scope = await confirmBinding(self, binding);
    return readTransaction(self, async (db) => {
      const prepared = await restoreReviewBinding(scope, self.store, db, binding);
      try {
        const change = (await prepared.lease.changes()).find(change => change.path === path && equal(change.before, before) && equal(change.after, after));
        if (!change)
          throw new executionWorkspaces.WorkspaceError('Conflict');
        return await prepared.lease.changeContent(change);
      } finally {
        await prepared.lease[Symbol.asyncDispose]();
      }
    });
  });
}

export function listWorkspaceReviews(self: WorkspaceSubmissionService, conversation: string, workspaceResource: string, cursor: string | null, limit: number) {
  return worker(async () => {
    const scope = await confirmScope(self, conversation, workspaceResource);
    return readTransaction(self, async (db) => {
      await scope.checkBinding(db);
      return executionWorkspaces.history.list(db, conversation, workspaceResource, cursor, limit);
    });
  });
}
