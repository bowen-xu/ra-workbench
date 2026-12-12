import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
// Hold the selected lease mutex and durable permission guard through physical file access.
import type { FileBackend, WorkspaceGrant } from '../file.mts';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceManifestSerde } from '@research-assistant/agent-core/workspace';
import type { WorkspaceLease } from '../../workspace.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import type { Binding, ConfirmedWorkspace } from '../../repository/execution-workspaces.mts';
import * as submissions from '../../repository/submissions.mts';
import { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { nativeScopeForContext } from '../../workspace-resources.mts';
import { RunError } from '@research-assistant/agent-core/runner';
import { sameJson } from '../json.mts';
import { confirmSubmissionWorkspace, confirmBoundWorkspace } from '../../workspace-scope.mts';

const bindingEqual = (a: Binding, b: Binding) => a.conversation_id === b.conversation_id && a.request_id === b.request_id && a.turn_id === b.turn_id && a.context_snapshot_id === b.context_snapshot_id && a.resource_id === b.resource_id && a.lease_id === b.lease_id && a.manifest_hash === b.manifest_hash;

export async function deliveryBinding(self: FileBackend): Promise<Binding> {
  if (self.workspace) {
    const owned = await self.workspace.workspace(self.record);
    const expected = structuredClone(owned.binding);
    await owned.host.inspectOwned(lease => {
      const identity = lease.manifest().identity;
      if (identity.conversation_id !== expected.conversation_id || identity.turn_id !== expected.turn_id || identity.lease_id !== expected.lease_id) {
        throw new RunError('ToolRejected');
      }
    });
    return expected;
  }
  const scope = await confirmSubmissionWorkspace({ store: self.store }, self.record);
  const db = await self.store.connection();
  try {
    const found = await executionWorkspaces.readForReview(db.raw, self.record.conversation_id, self.record.request_id, scope);
    if (!found)
      throw new Error('no execution workspace');
    return found[0];
  } finally {
    await db.close();
  }
}

export async function withLease<T>(self: FileBackend, operation: (backend: FileBackend, db: Connection, lease: WorkspaceLease, expected: Binding, grant: WorkspaceGrant, scope: ConfirmedWorkspace) => Promise<T>): Promise<T> {
  const backend = self.clone();
  backend.scope = await nativeScopeForContext(self.store, self.record);
  const access = async (lease: WorkspaceLease, expected: Binding, grant: WorkspaceGrant) => {
    await lease.workingDirectory();
    const scope = await confirmBoundWorkspace({ store: backend.store }, expected);
    const db = await backend.store.connection();
    try {
      const stored = await submissions.read(db.raw, backend.record.conversation_id, backend.record.request_id);
      if (expected.conversation_id !== backend.record.conversation_id || expected.request_id !== backend.record.request_id || expected.turn_id !== backend.record.turn_id || expected.context_snapshot_id !== backend.record.context_snapshot_id || stored === null || !ownedValueEqual(stored, backend.record)) {
        throw new Error('workspace binding changed');
      }
      if (grant.kind === 'Original') {
        const found = await executionWorkspaces.read(db.raw, expected.conversation_id, expected.request_id, scope);
        if (!found)
          throw new Error('no approved execution workspace');
        const [binding, manifest] = found;
        if (!bindingEqual(binding, expected) || !Buffer.from(WorkspaceManifestSerde.encode(manifest)).equals(Buffer.from(WorkspaceManifestSerde.encode(lease.manifest())))) {
          throw new Error('workspace binding changed');
        }
        await executionWorkspaces.authorize(db.raw, binding, manifest, scope);
      } else {
        await executionWorkspaces.generation.authorize(db.raw, expected, grant.generation, grant.predecessor, lease.manifest(), scope);
      }
      await lease.changes();
      return await operation(backend, db.raw, lease, expected, grant, scope);
    } finally {
      await db.close();
    }
  };
  if (self.workspace) {
    const owned = await self.workspace.workspace(self.record);
    return owned.host.withOwnedLeaseMut(lease => access(lease, owned.binding, owned.grant));
  }
  const prepared = await WorkspaceSubmissionService.fromAppStore(self.store).restoreWorkspace(await self.receipt(), self.record.context_snapshot_id);
  try {
    return await access(prepared.lease, prepared.binding, { kind: 'Original' });
  } finally {
    await prepared.lease[Symbol.asyncDispose]();
  }
}

export function changesEmpty(self: FileBackend) {
  return withLease(self, async (_backend, _db, lease) => (await lease.changes()).length === 0);
}

export function sealForDelivery(self: FileBackend) {
  return withLease(self, async (_backend, db, lease, binding, grant) => {
    await db.exec('begin');
    try {
      if (grant.kind === 'Original') {
        await executionWorkspaces.revokeBindingIn(db, binding);
      } else {
        await executionWorkspaces.generation.revokeBindingIn(db, binding, grant.generation, grant.predecessor);
      }
      await db.exec('commit');
    } catch (cause) {
      try {
        await db.exec('rollback');
      } catch { }
      throw cause;
    }
    await lease.releaseForDelivery();
  });
}
