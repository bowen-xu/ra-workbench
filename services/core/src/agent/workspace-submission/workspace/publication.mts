// Staging precedes ChangeSet publication; the original content writer excludes GC through every byte and SQL phase.
import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { PeriodicTask } from '../../../runtime/periodic-task.mts';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { assertContentAccess, type ContentAccessToken } from '../../../storage/content-access.mts';
import { checkBinding, WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { Binding } from '../../repository/execution-workspaces.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import * as changeSets from '../../repository/change-sets.mts';
import { ProposalObjects, LeaseError } from '../../workspace.mts';
import { FileChangeSerde, type FileChange, type FileVersion } from '@research-assistant/agent-core/workspace';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { revisionChanges, type GitRevisionFile } from '../../git.mts';
import { Error as E, worker, bindingEqual, type PreparedWorkspace } from '../workspace.mts';
import * as review from './review.mts';
import { confirmBinding, type ConfirmedScope } from '../scope.mts';
import * as staging from './object-staging.mts';

const ChangesSerde = defineSerde<readonly FileChange[]>({ kind: 'array', item: FileChangeSerde.shape });
const sameChanges = (a: readonly FileChange[], b: readonly FileChange[]) => Buffer.from(ChangesSerde.encode(a)).equals(Buffer.from(ChangesSerde.encode(b)));

function bytes(changes: readonly FileChange[]) {
  let total = 0n;
  for (const change of changes) {
    for (const version of [change.before, change.after]) {
      if (version !== null) {
        total += version.byte_size;
        if (total > 18446744073709551615n)
          throw new E('Storage');
      }
    }
  }
  return total;
}

async function capacity(store: AppStore, size: bigint) {
  try {
    await store.ensureContentImportCapacity(size);
  } catch {
    throw new E('Storage');
  }
}

export function publishWorkspaceChanges(self: WorkspaceSubmissionService, binding: Binding, expected: readonly FileChange[]) {
  return worker(async () => {
    const scope = await confirmBinding(self, binding);
    let entered = false;
    try {
      return await self.store.withContentWrite(async (content) => {
        entered = true;
        let workspace: PreparedWorkspace | null = null;
        let objects: ProposalObjects | null = null;
        try {
          const db = await self.store.connection().catch(() => {
            throw new E('Storage');
          });
          try {
            workspace = await review.restoreReviewBinding(scope, self.store, db.raw, binding);
          } finally {
            await db.close();
          }
          if (!bindingEqual(workspace.binding, binding) || expected.length === 0 || !sameChanges(await workspace.lease.changes(), expected)) {
            throw new executionWorkspaces.WorkspaceError('Conflict');
          }
          await capacity(self.store, bytes(expected));
          let root: string;
          try {
            root = await realpath(self.store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          objects = await ProposalObjects.open(root);
          let failure: E | null = null;
          try {
            await workspace.lease.visitChangeBytes(expected, async (change, side, bytes) => {
              const version = side === 'Before' ? change.before : change.after;
              if (version === null)
                throw new LeaseError('Conflict');
              try {
                await staging.stage(self.store, objects!, version, bytes);
              } catch (cause) {
                failure = E.from(cause);
                throw new LeaseError('Unavailable');
              }
            });
          } catch (cause) {
            throw failure ?? new E('Lease', cause);
          }
          return await publishStagedChanges(self.store, binding, expected, scope, content);
        } finally {
          await objects?.[Symbol.asyncDispose]();
          await workspace?.lease[Symbol.asyncDispose]();
        }
      });
    } catch (cause) {
      if (!entered) throw new E('Storage');
      throw cause;
    }
  });
}

export function publishExternalChanges(self: WorkspaceSubmissionService, binding: Binding, expected: readonly FileChange[], payloads: readonly (readonly [string, Uint8Array])[]) {
  return worker(async () => {
    const scope = await confirmBinding(self, binding);
    let entered = false;
    try {
      return await self.store.withContentWrite(async (content) => {
        entered = true;
        let workspace: PreparedWorkspace | null = null;
        let objects: ProposalObjects | null = null;
        try {
          const db = await self.store.connection().catch(() => {
            throw new E('Storage');
          });
          try {
            workspace = await review.restoreReview(scope, self.store, db.raw, {
              conversation_id: binding.conversation_id,
              request_id: binding.request_id,
              resource_id: binding.resource_id,
            }, binding.context_snapshot_id);
          } finally {
            await db.close();
          }
          if (!bindingEqual(workspace.binding, binding) || expected.length === 0) {
            throw new executionWorkspaces.WorkspaceError('Conflict');
          }
          changeSets.validateInventory(workspace.lease.manifest(), expected);
          const values = new Map(payloads);
          await capacity(self.store, bytes(expected));
          let root: string;
          try {
            root = await realpath(self.store.contentDirectory());
          } catch {
            throw new E('Storage');
          }
          objects = await ProposalObjects.open(root);
          let failure: E | null = null;
          try {
            await workspace.lease.visitBaselineChangeBytes(expected, async (change, bytes) => {
              if (change.before === null)
                throw new LeaseError('Conflict');
              try {
                await staging.stage(self.store, objects!, change.before, bytes);
              } catch (cause) {
                failure = E.from(cause);
                throw new LeaseError('Unavailable');
              }
            });
          } catch (cause) {
            throw failure ?? new E('Lease', cause);
          }
          for (const change of expected) {
            const version = change.after;
            if (version === null)
              continue;
            const payload = values.get(version.sha256);
            if (payload === undefined)
              throw new LeaseError('Conflict');
            await staging.stage(self.store, objects, version, payload);
          }
          return await publishStagedChanges(self.store, binding, expected, scope, content);
        } finally {
          await objects?.[Symbol.asyncDispose]();
          await workspace?.lease[Symbol.asyncDispose]();
        }
      });
    } catch (cause) {
      if (!entered) throw new E('Storage');
      throw cause;
    }
  });
}

export function recoverProposalObjects(self: WorkspaceSubmissionService) {
  return worker(() => staging.recover(self.store));
}

export async function publishStagedChanges(
  store: AppStore,
  binding: Binding,
  expected: readonly FileChange[],
  scope: executionWorkspaces.ConfirmedWorkspace,
  content: ContentAccessToken,
) {
  try {
    assertContentAccess(content);
  } catch {
    throw new E('Storage');
  }
  const db = await store.connection().catch(() => {
    throw new E('Storage');
  });
  try {
    try {
      await db.raw.exec('begin immediate');
    } catch {
      throw new E('Storage');
    }
    let id: string;
    try {
      id = await changeSets.publishIn(db.raw, randomUUID(), binding, expected, scope);
    } catch (cause) {
      let confirmed = true;
      try {
        await db.raw.exec('rollback');
        confirmed = !db.raw.inTransaction;
      } catch {
        confirmed = false;
      }
      if (confirmed)
        throw E.from(cause);
      db.requireRecovery();
      throw new E('RecoveryRequired');
    }
    let confirmed = true;
    try {
      await db.raw.exec('commit');
      confirmed = !db.raw.inTransaction;
    } catch {
      confirmed = false;
    }
    if (confirmed)
      return id;
    if (db.raw.inTransaction) {
      try {
        await db.raw.exec('rollback');
      } catch { }
    }
    db.requireRecovery();
    throw new E('RecoveryRequired');
  } finally {
    await db.close();
  }
}

export function scheduleObjectRecovery(store: AppStore) {
  const service = WorkspaceSubmissionService.fromAppStore(store);
  return new PeriodicTask(async () => {
    try {
      const [, unresolved] = await recoverProposalObjects(service);
      if (unresolved > 0n) {
        console.error(`Agent proposal objects require recovery: ${unresolved}`);
      }
    } catch {
      console.error('Agent proposal object recovery unavailable');
    }
  }, 60 * 60 * 1000);
}

async function stageObjectInTransaction(db: Connection, objects: ProposalObjects, version: FileVersion, data: Uint8Array): Promise<void> {
  const existing = await db.get('select relative_path,byte_size from content_objects where sha256=?1', [version.sha256]);
  if (existing !== undefined) {
    if (BigInt(existing.byte_size as bigint) !== version.byte_size) {
      throw new LeaseError('Conflict');
    }
    await objects.verifyRegistered(version, String(existing.relative_path));
    return;
  }
  const relPath = await objects.stage(version, data);
  await objects.verifyRegistered(version, relPath);
  await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/octet-stream',?3,strftime('%Y-%m-%dT%H:%M:%fZ','now')) on conflict(sha256) do nothing", [version.sha256, relPath, version.byte_size]);
  const saved = await db.get('select relative_path,byte_size from content_objects where sha256=?1', [version.sha256]);
  if (saved === undefined)
    throw new E('Storage');
  if (BigInt(saved.byte_size as bigint) !== version.byte_size) {
    throw new LeaseError('Conflict');
  }
  await objects.verifyRegistered(version, String(saved.relative_path));
  await db.run("insert into content_object_gc_candidates(content_sha256,unreferenced_since,not_before,reason) select ?1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days'),'live_reference_removed' where not exists(select 1 from content_object_references where content_sha256=?1) on conflict(content_sha256) do nothing", [version.sha256]);
}
/** Publishes an external revision snapshot as a reviewed ChangeSet inside an
 * active plugin write transaction (lock L3). `content` proves the caller took
 * the content lock (L1) before that transaction; objects are staged by atomic
 * temp -> rename, so a shared proof excludes GC without blocking readers. */
export async function publishRevisionInTransaction(store: AppStore, db: Connection, content: ContentAccessToken, input: {
  readonly conversationId: string;
  readonly requestId: string;
  readonly resourceId: string;
  readonly contextSnapshotId: string;
  readonly files: readonly GitRevisionFile[];
}): Promise<{
  readonly proposalId: string;
  readonly changeCount: number;
}> {
  const scope: ConfirmedScope = {
    resource: input.resourceId,
    checkBinding: conn => checkBinding(conn, input.conversationId, input.resourceId),
  };
  try {
    assertContentAccess(content);
  } catch {
    throw new E('Storage');
  }
  let workspace: PreparedWorkspace | null = null;
  let objects: ProposalObjects | null = null;
  try {
    workspace = await review.restoreReview(scope, store, db, {
      conversation_id: input.conversationId,
      request_id: input.requestId,
      resource_id: input.resourceId,
    }, input.contextSnapshotId);
    const baselineFiles = workspace.lease.manifest().files;
    const sources = new Map(baselineFiles.map(entry => [entry.file.path, entry.source]));
    const changes = revisionChanges(baselineFiles.map(entry => entry.file), input.files).map(change => ({ ...change, source: sources.get(change.path) ?? null }));
    if (changes.length === 0)
      return { proposalId: '', changeCount: 0 };
    changeSets.validateInventory(workspace.lease.manifest(), changes);
    await capacity(store, bytes(changes));
    let root: string;
    try {
      root = await realpath(store.contentDirectory());
    } catch {
      throw new E('Storage');
    }
    objects = await ProposalObjects.open(root);
    let failure: E | null = null;
    try {
      await workspace.lease.visitBaselineChangeBytes(changes, async (change, raw) => {
        if (change.before === null)
          throw new LeaseError('Conflict');
        try {
          await stageObjectInTransaction(db, objects!, change.before, raw);
        } catch (cause) {
          failure = E.from(cause);
          throw new LeaseError('Unavailable');
        }
      });
    } catch (cause) {
      throw failure ?? new E('Lease', cause);
    }
    const payloads = new Map(input.files.map(file => [createHash('sha256').update(file.bytes).digest('hex'), file.bytes]));
    for (const change of changes) {
      const version = change.after;
      if (version === null)
        continue;
      const payload = payloads.get(version.sha256);
      if (payload === undefined)
        throw new LeaseError('Conflict');
      await stageObjectInTransaction(db, objects, version, payload);
    }
    const proposalId = await changeSets.publishIn(db, randomUUID(), workspace.binding, changes, scope);
    return { proposalId, changeCount: changes.length };
  } finally {
    await objects?.[Symbol.asyncDispose]();
    await workspace?.lease[Symbol.asyncDispose]();
  }
}
