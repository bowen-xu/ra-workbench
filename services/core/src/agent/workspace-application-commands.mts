// Original workspace_application_commands: host-only application coordination.
import { defineSerde, type Shape, type Field } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../storage/index.mts';
import { BufferSerde, Error as WorkspaceCommandError, sourceError, type Buffer } from './workspace-commands.mts';
import { UndoCheckpointVersionSerde, type UndoCheckpointVersion } from './workspace-submission/workspace/undo-checkpoint.mts';
import type { WorkspaceError } from './workspace-submission/workspace.mts';
import type { ApplicationScope } from './repository/proposal-applications.mts';
import type { ProposalRequest } from './workspace-proposal-commands.mts';
import * as native from './workspace-application-commands/native.mts';

export * as discovery from './workspace-application-commands/discovery.mts';
export * as restoration from './workspace-application-commands/restoration.mts';
export * as undo from './workspace-application-commands/undo.mts';
export * as undoRestoration from './workspace-application-commands/undo-restoration.mts';

export interface Scope {
  conversationId: string;
  resourceId: string;
  proposalId: string;
  operationId: string;
}
export const ScopeSerde = defineSerde<Scope>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    proposalId: { shape: { kind: 'uuid' } },
    operationId: { shape: { kind: 'uuid' } },
  },
});

export interface Observation {
  path: string;
  sessionId: string;
  revision: string;
  text: string;
}
export const ObservationSerde = defineSerde<Observation>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    path: { shape: { kind: 'string' } },
    sessionId: { shape: { kind: 'uuid' } },
    revision: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
  },
});

export function checkpointSourceError(cause: WorkspaceError, scope: ApplicationScope | null): WorkspaceCommandError {
  return scope === null ? native.error(cause) : sourceError(cause, scope.conversation, scope.workspaceResource, scope.operation, native.error);
}
export type Request = {
  action: 'begin' | 'resume';
  scope: Scope;
  buffers: readonly Buffer[];
} | {
  action: 'read' | 'rollbackDisk';
  scope: Scope;
} | {
  action: 'prepareEditor';
  scope: Scope;
  current: Observation;
} | {
  action: 'confirmEditor';
  scope: Scope;
  actual: Observation;
} | {
  action: 'deferEditor' | 'applyDisk' | 'reconcileDisk';
  scope: Scope;
  path: string;
} | {
  action: 'prepareRollback';
  scope: Scope;
  buffers: readonly Buffer[];
  checkpointVersions: readonly UndoCheckpointVersion[];
} | {
  action: 'rollbackRemainder';
  scope: Scope;
  buffers: readonly Buffer[] | null;
  checkpointVersions: readonly UndoCheckpointVersion[];
};
const scopeField: Readonly<Record<'scope', Field>> = { scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } } };
const buffers: Shape = { kind: 'array', item: { kind: 'ref', resolve: () => BufferSerde.shape } };
const versions = {
  shape: {
    kind: 'array',
    item: { kind: 'ref', resolve: () => UndoCheckpointVersionSerde.shape },
  } as Shape,
  default: [],
};
const struct = (fields: Readonly<Record<string, Field>>): Shape => ({
  kind: 'struct',
  denyUnknown: true,
  fields,
});
export const RequestSerde = defineSerde<Request>({
  kind: 'enum',
  tag: 'action',
  denyUnknown: true,
  variants: [
    ...['begin', 'resume'].map(name => ({ name, shape: struct({ ...scopeField, buffers: { shape: buffers } }) })),
    ...['read', 'rollbackDisk'].map(name => ({ name, shape: struct(scopeField) })),
    {
      name: 'prepareEditor',
      shape: struct({
        ...scopeField,
        current: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } },
      }),
    },
    {
      name: 'confirmEditor',
      shape: struct({
        ...scopeField,
        actual: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } },
      }),
    },
    ...['deferEditor', 'applyDisk', 'reconcileDisk'].map(name => ({ name, shape: struct({ ...scopeField, path: { shape: { kind: 'string' } } }) })),
    {
      name: 'prepareRollback',
      shape: struct({
        ...scopeField,
        buffers: { shape: buffers },
        checkpointVersions: versions,
      }),
    },
    {
      name: 'rollbackRemainder',
      shape: struct({
        ...scopeField,
        buffers: { shape: { kind: 'option', item: buffers }, default: null },
        checkpointVersions: versions,
      }),
    },
  ],
});
export type Target = {
  kind: 'disk';
} | {
  kind: 'editor';
  sessionId: string;
  revision: string;
  resultRevision: string | null;
};

export interface File {
  path: string;
  phase: string;
  target: Target;
}
export const TargetSerde = defineSerde<Target>({
  kind: 'enum',
  tag: 'kind',
  variants: [
    { name: 'disk', shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {},
      } },
    {
      name: 'editor',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          sessionId: { shape: { kind: 'uuid' } },
          revision: { shape: { kind: 'uuid' } },
          resultRevision: { shape: { kind: 'option', item: { kind: 'uuid' } } },
        },
      },
    },
  ],
});
export const FileSerde = defineSerde<File>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    path: { shape: { kind: 'string' } },
    phase: { shape: { kind: 'string' } },
    target: { shape: { kind: 'ref', resolve: () => TargetSerde.shape } },
  },
});
export type Response = {
  kind: 'state';
  schemaVersion: number;
  scope: Scope;
  status: string;
  files: readonly File[];
} | {
  kind: 'edit';
  schemaVersion: number;
  scope: Scope;
  expected: Observation;
  text: string;
};
export const ResponseSerde = defineSerde<Response>({
  kind: 'enum',
  tag: 'kind',
  variants: [
    {
      name: 'state',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          schemaVersion: { shape: { kind: 'u8' } },
          scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
          status: { shape: { kind: 'string' } },
          files: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => FileSerde.shape } } },
        },
      },
    },
    {
      name: 'edit',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          schemaVersion: { shape: { kind: 'u8' } },
          scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
          expected: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } },
          text: { shape: { kind: 'string' } },
        },
      },
    },
  ],
});
export { execute, find } from './workspace-application-commands/native.mts';

export async function agentFindWorkspaceProposalApplication(store: AppStore, request: ProposalRequest): Promise<Response | null> {
  if (process.platform !== 'darwin') {
    throw new WorkspaceCommandError('UnsupportedPlatform');
  }
  return native.find(store, request);
}

export async function agentWorkspaceProposalApplication(store: AppStore, request: Request): Promise<Response> {
  if (process.platform !== 'darwin') {
    throw new WorkspaceCommandError('UnsupportedPlatform');
  }
  return native.execute(store, request);
}
