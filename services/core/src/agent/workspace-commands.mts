// Original workspace_workspace_commands: explicit host consent; never a model tool.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../storage/index.mts';
import type { AgentSessionService } from './service.mts';
import { WorkspaceSubmissionService, WorkspaceSubmissionError, WorkspaceNativeError, type WorkspaceSubmissionReceipt } from './workspace-submission.mts';
import { WorkspaceError, confirmChangeSetOf, type PreparedWorkspace } from './workspace-submission/workspace.mts';
import * as workspaces from './repository/execution-workspaces.mts';
import { PrepareCommandError } from './workspace-submission-commands.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';
import { confirmBoundWorkspace } from './workspace-scope.mts';
import type { ExecutionWorkspaceRequest } from './execution-workspace-capture.mts';

export class Scope {
  constructor(readonly conversationId: string, readonly requestId: string, readonly resourceId: string, readonly contextSnapshotId: string) { }
  validate(): void {
    if ([this.conversationId, this.requestId, this.resourceId, this.contextSnapshotId].includes('00000000-0000-0000-0000-000000000000')) {
      throw new WorkspaceCommandError('InvalidInput');
    }
  }
  receipt(): WorkspaceSubmissionReceipt {
    return {
      conversation_id: this.conversationId,
      request_id: this.requestId,
      resource_id: this.resourceId,
    };
  }
}
export const ScopeSerde = defineSerde<Scope>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      conversationId: { shape: { kind: 'uuid' } },
      requestId: { shape: { kind: 'uuid' } },
      resourceId: { shape: { kind: 'uuid' } },
      contextSnapshotId: { shape: { kind: 'uuid' } },
    },
  },
  decode(value) {
    const v = value as Scope;
    return new Scope(v.conversationId, v.requestId, v.resourceId, v.contextSnapshotId);
  },
  encode(value) {
    return value;
  },
});

export interface Buffer {
  path: string;
  expectedDiskSha256: string;
  sessionId: string;
  revision: string;
  text: string;
}
export const BufferSerde = defineSerde<Buffer>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    path: { shape: { kind: 'string' } },
    expectedDiskSha256: { shape: { kind: 'string' } },
    sessionId: { shape: { kind: 'uuid' } },
    revision: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
  },
});

export interface PrepareRequest {
  scope: Scope;
  buffers: readonly Buffer[];
}
export const PrepareRequestSerde = defineSerde<PrepareRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    scope: { shape: ScopeSerde.shape },
    buffers: { shape: { kind: 'array', item: BufferSerde.shape } },
  },
});

export interface NextIdentity {
  scope: Scope;
  generation: number;
  predecessorDeliveryId: string;
  leaseId: string;
}

export interface PrepareNextRequest extends NextIdentity {
  buffers: readonly Buffer[];
}
const nextFields = {
  scope: { shape: ScopeSerde.shape },
  generation: { shape: { kind: 'u32' } as const },
  predecessorDeliveryId: { shape: { kind: 'uuid' } as const },
  leaseId: { shape: { kind: 'uuid' } as const },
};
export const NextIdentitySerde = defineSerde<NextIdentity>({
  kind: 'struct',
  denyUnknown: true,
  fields: nextFields,
});
export const PrepareNextRequestSerde = defineSerde<PrepareNextRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { ...nextFields, buffers: { shape: { kind: 'array', item: BufferSerde.shape } } },
});

export class Confirmation {
  constructor(readonly scope: Scope, readonly turnId: string, readonly leaseId: string, readonly manifestHash: string) { }
  binding(): workspaces.Binding {
    this.scope.validate();
    if ([this.turnId, this.leaseId].includes('00000000-0000-0000-0000-000000000000') || globalThis.Buffer.byteLength(this.manifestHash) !== 64 || ![...globalThis.Buffer.from(this.manifestHash)].every(b => b >= 48 && b <= 57 || b >= 97 && b <= 102)) {
      throw new WorkspaceCommandError('InvalidInput');
    }
    return {
      conversation_id: this.scope.conversationId,
      request_id: this.scope.requestId,
      resource_id: this.scope.resourceId,
      context_snapshot_id: this.scope.contextSnapshotId,
      turn_id: this.turnId,
      lease_id: this.leaseId,
      manifest_hash: this.manifestHash,
    };
  }
}
export const ConfirmationSerde = defineSerde<Confirmation>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      scope: { shape: ScopeSerde.shape },
      turnId: { shape: { kind: 'uuid' } },
      leaseId: { shape: { kind: 'uuid' } },
      manifestHash: { shape: { kind: 'string' } },
    },
  },
  decode(value) {
    const v = value as Confirmation;
    return new Confirmation(v.scope, v.turnId, v.leaseId, v.manifestHash);
  },
  encode(value) {
    return value;
  },
});

export interface FilePreview {
  path: string;
  byteSize: bigint;
  hasEditorBuffer: boolean;
}

export interface Preview {
  schemaVersion: number;
  conversationId: string;
  requestId: string;
  resourceId: string;
  contextSnapshotId: string;
  turnId: string;
  leaseId: string;
  manifestHash: string;
  policy: string;
  approved: boolean;
  files: readonly FilePreview[];
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    leaseId: { shape: { kind: 'uuid' } },
    manifestHash: { shape: { kind: 'string' } },
    policy: { shape: { kind: 'string' } },
    approved: { shape: { kind: 'bool' } },
    files: {
      shape: {
        kind: 'array',
        item: {
          kind: 'struct',
          denyUnknown: false,
          fields: {
            path: { shape: { kind: 'string' } },
            byteSize: { shape: { kind: 'u64' } },
            hasEditorBuffer: { shape: { kind: 'bool' } },
          },
        },
      },
    },
  },
});

export class WorkspaceCommandError extends globalThis.Error {
  constructor(readonly kind: 'InvalidInput' | 'Busy' | 'Conflict' | 'NotFound' | 'Denied' | 'Unavailable' | 'RecoveryRequired' | 'UnsupportedPlatform' | 'Source', readonly original: PrepareCommandError | null = null) {
    super(kind, { cause: original });
  }
  toJSON(): JsonValue {
    return this.kind === 'Source' ? this.original!.toJSON() : this.kind[0]!.toLowerCase() + this.kind.slice(1);
  }
}
export { WorkspaceCommandError as Error };
export const ErrorSerde = defineSerde<WorkspaceCommandError>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('workspace command error is serialize-only');
  },
  write(value) {
    return (value as WorkspaceCommandError).toJSON();
  },
});

export function sourceError(cause: unknown, conversationId: string, resourceId: string, operationId: string, fallback: (cause: WorkspaceError) => WorkspaceCommandError): WorkspaceCommandError {
  if (!(cause instanceof WorkspaceError))
    throw cause;
  if (cause.kind === 'Submission' && cause.original instanceof WorkspaceSubmissionError && cause.original.kind === 'Native') {
    if (!(cause.original.original instanceof WorkspaceNativeError))
      throw cause;
    return new WorkspaceCommandError('Source', new PrepareCommandError('Native', cause.original.original, {
      conversationId,
      resourceId,
      operationId,
    }));
  }
  return fallback(cause);
}

export function preparationError(cause: unknown, scope: Scope): WorkspaceCommandError {
  return sourceError(cause, scope.conversationId, scope.resourceId, scope.requestId, error);
}

export function error(cause: unknown): WorkspaceCommandError {
  if (!(cause instanceof WorkspaceError))
    throw cause;
  if (cause.kind === 'NotFound')
    return new WorkspaceCommandError('NotFound');
  if (cause.kind === 'Binding') {
    if (!(cause.original instanceof workspaces.WorkspaceError))
      throw cause;
    if (cause.original.code === 'Conflict') {
      return new WorkspaceCommandError('Conflict');
    }
    if (cause.original.code === 'Denied') {
      return new WorkspaceCommandError('Denied');
    }
  }
  if (cause.kind === 'Submission') {
    if (!(cause.original instanceof WorkspaceSubmissionError))
      throw cause;
    if (cause.original.kind === 'Unbound') {
      return new WorkspaceCommandError('Denied');
    }
  }
  return new WorkspaceCommandError(cause.kind === 'RecoveryRequired' ? 'RecoveryRequired' : 'Unavailable');
}
const requestWorkspace = (resourceId: string, buffers: readonly Buffer[]): ExecutionWorkspaceRequest => ({
  resourceId,
  buffers: buffers.map(b => ({
    path: b.path,
    expectedDiskSha256: b.expectedDiskSha256,
    text: b.text,
    editor: { session_id: b.sessionId, revision: b.revision },
  })),
});
const via = async <T,>(body: () => Promise<T>, adapt = error): Promise<T> => {
  try {
    return await body();
  } catch (cause) {
    throw adapt(cause);
  }
};

async function retained<T>(body: () => Promise<T>): Promise<T> {
  const owner = new WorkerRetention();
  try {
    try {
      return await owner.spawn(body);
    } catch (cause) {
      if (cause instanceof WorkspaceCommandError)
        throw cause;
      throw new WorkspaceCommandError('Unavailable');
    }
  } finally {
    await owner[Symbol.asyncDispose]();
  }
}

async function preview(store: AppStore, prepared: PreparedWorkspace): Promise<Preview> {
  try {
    return await retained(async () => {
      const binding = prepared.binding, manifest = prepared.lease.manifest();
      let approved = false;
      const confirmed = await confirmBoundWorkspace({ store }, binding).catch((cause: unknown) => {
        if (cause instanceof workspaces.WorkspaceError && cause.code === 'Denied') {
          return null;
        }
        throw new WorkspaceCommandError('Conflict');
      });
      if (confirmed !== null) {
        let db;
        try {
          db = await store.connection();
        } catch {
          throw new WorkspaceCommandError('Unavailable');
        }
        try {
          try {
            await workspaces.authorize(db.raw, binding, manifest, confirmed);
            approved = true;
          } catch (cause) {
            if (cause instanceof workspaces.WorkspaceError && cause.code === 'Denied') {
              approved = false;
            } else {
              throw new WorkspaceCommandError('Conflict');
            }
          }
        } finally {
          await db.close();
        }
      }
      return {
        schemaVersion: 1,
        conversationId: binding.conversation_id,
        requestId: binding.request_id,
        resourceId: binding.resource_id,
        contextSnapshotId: binding.context_snapshot_id,
        turnId: binding.turn_id,
        leaseId: binding.lease_id,
        manifestHash: binding.manifest_hash,
        policy: 'offline_workspace_v1',
        approved,
        files: manifest.files.map(f => ({
          path: f.file.path,
          byteSize: f.file.version.byte_size,
          hasEditorBuffer: f.source.editor !== null,
        })),
      };
    });
  } finally {
    await prepared.lease[Symbol.asyncDispose]();
  }
}

export async function prepare(store: AppStore, request: PrepareRequest): Promise<Preview> {
  request.scope.validate();
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const prepared = await via(() => service.prepareWorkspace(request.scope.receipt(), request.scope.contextSnapshotId, requestWorkspace(request.scope.resourceId, request.buffers)), cause => preparationError(cause, request.scope));
  const approved = await via(() => service.approveWorkspace(prepared));
  return preview(store, approved);
}

export async function prepareNext(store: AppStore, request: PrepareNextRequest): Promise<Confirmation> {
  request.scope.validate();
  if (request.generation === 0 || [request.predecessorDeliveryId, request.leaseId].includes('00000000-0000-0000-0000-000000000000')) {
    throw new WorkspaceCommandError('InvalidInput');
  }
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const prepared = await via(() => service.prepareNextWorkspace(request.scope.receipt(), request.scope.contextSnapshotId, request.generation, request.predecessorDeliveryId, request.leaseId, requestWorkspace(request.scope.resourceId, request.buffers)), cause => preparationError(cause, request.scope));
  let approved;
  try {
    approved = await service.approveNextWorkspace(prepared, request.generation, request.predecessorDeliveryId);
  } catch {
    throw new WorkspaceCommandError('RecoveryRequired');
  }
  try {
    return new Confirmation(request.scope, approved.binding.turn_id, approved.binding.lease_id, approved.binding.manifest_hash);
  } finally {
    await approved.lease[Symbol.asyncDispose]();
  }
}

export async function recoverNext(store: AppStore, request: NextIdentity): Promise<Confirmation> {
  request.scope.validate();
  if (request.generation === 0 || [request.predecessorDeliveryId, request.leaseId].includes('00000000-0000-0000-0000-000000000000')) {
    throw new WorkspaceCommandError('InvalidInput');
  }
  const scope = request.scope;
  const state = await retained(async () => {
    let db;
    try {
      db = await store.connection();
    } catch {
      throw new WorkspaceCommandError('Unavailable');
    }
    try {
      let saved;
      try {
        saved = await db.raw.get(SQL_RECOVER, [
          scope.conversationId,
          scope.requestId,
          scope.resourceId,
          scope.contextSnapshotId,
          request.generation,
          request.predecessorDeliveryId,
          request.leaseId,
        ]);
      } catch {
        throw new WorkspaceCommandError('Unavailable');
      }
      if (saved === undefined)
        throw new WorkspaceCommandError('NotFound');
      return String(saved.state);
    } finally {
      await db.close();
    }
  });
  const service = WorkspaceSubmissionService.fromAppStore(store);
  let approved;
  switch (state) {
    case 'preparing':
    case 'prepared': {
      const prepared = state === 'preparing' ? await via(() => service.recoverNextWorkspace(scope.receipt(), scope.contextSnapshotId, request.generation, request.predecessorDeliveryId, request.leaseId)) : await via(() => service.restorePreparedNextWorkspace(scope.receipt(), scope.contextSnapshotId, request.generation, request.predecessorDeliveryId, request.leaseId));
      try {
        approved = await service.approveNextWorkspace(prepared, request.generation, request.predecessorDeliveryId);
      } catch {
        throw new WorkspaceCommandError('RecoveryRequired');
      }
      break;
    }
    case 'approved':
      approved = await via(() => service.restoreNextWorkspace(scope.receipt(), scope.contextSnapshotId, request.generation, request.predecessorDeliveryId, request.leaseId));
      break;
    case 'revoked': throw new WorkspaceCommandError('Denied');
    default: throw new WorkspaceCommandError('Conflict');
  }
  try {
    return new Confirmation(scope, approved.binding.turn_id, approved.binding.lease_id, approved.binding.manifest_hash);
  } finally {
    await approved.lease[Symbol.asyncDispose]();
  }
}

export async function restore(store: AppStore, scope: Scope): Promise<Preview> {
  scope.validate();
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const prepared = await via(() => service.restoreWorkspace(scope.receipt(), scope.contextSnapshotId));
  return preview(store, await via(() => service.approveWorkspace(prepared)));
}

export async function approve(store: AppStore, request: Confirmation): Promise<Preview> {
  const expected = request.binding();
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const prepared = await via(() => service.restoreWorkspace(request.scope.receipt(), request.scope.contextSnapshotId));
  if (!ownedValueEqual(prepared.binding, expected)) {
    await prepared.lease[Symbol.asyncDispose]();
    throw new WorkspaceCommandError('Conflict');
  }
  return preview(store, await via(() => service.approveWorkspace(prepared)));
}

export async function revoke(store: AppStore, sessions: AgentSessionService, request: Confirmation): Promise<void> {
  const binding = request.binding();
  await via(() => WorkspaceSubmissionService.fromAppStore(store).revokeWorkspace(sessions, binding));
}
/** The scope of a resource's work, as a command asks for it before its own connection — for the resource, or for the command's own request or scope that names it: the package confirms that the resource still carries work. One it does not confirm is `Denied`, as the command's own lookup of the resource used to refuse; a check that cannot be made is `Unavailable`. */
export async function confirmedScope(store: AppStore, of: string | {
  readonly resourceId: string;
}): Promise<workspaces.ConfirmedWorkspace> {
  try {
    return await confirmChangeSetOf({ store }, typeof of === 'string' ? of : of.resourceId);
  } catch (cause) {
    throw new WorkspaceCommandError(cause instanceof workspaces.WorkspaceError && cause.code === 'Denied' ? 'Denied' : 'Unavailable');
  }
}

function supported(): void {
  if (process.platform !== 'darwin') {
    throw new WorkspaceCommandError('UnsupportedPlatform');
  }
}
export const agentPrepareWorkspace = (store: AppStore, request: PrepareRequest) => {
  supported();
  return prepare(store, request);
};
export const agentRestoreWorkspace = (store: AppStore, request: Scope) => {
  supported();
  return restore(store, request);
};
export const agentApproveWorkspace = (store: AppStore, request: Confirmation) => {
  supported();
  return approve(store, request);
};
export const agentRevokeWorkspace = (store: AppStore, sessions: AgentSessionService, request: Confirmation) => {
  supported();
  return revoke(store, sessions, request);
};
export const agentPrepareNextWorkspace = (store: AppStore, request: PrepareNextRequest) => {
  supported();
  return prepareNext(store, request);
};
export const agentRecoverNextWorkspace = (store: AppStore, request: NextIdentity) => {
  supported();
  return recoverNext(store, request);
};
const SQL_RECOVER = 'select state from agent_workspace_generations where conversation_id=?1 and request_id=?2 and resource_id=?3 and context_snapshot_id=?4 and generation=?5 and predecessor_delivery_id=?6 and lease_id=?7';
