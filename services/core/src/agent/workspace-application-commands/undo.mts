// Original undo.rs: independently admitted inverse operation, never apply authority reuse.
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../storage/index.mts';
import { ScopeSerde, ObservationSerde, ResponseSerde as ApplicationResponseSerde, type Scope, type Observation, type Response as ApplicationResponse } from '../workspace-application-commands.mts';
import { BufferSerde, Error as CommandError, sourceError, type Buffer } from '../workspace-commands.mts';
import { UndoCheckpointVersionSerde, type UndoCheckpointVersion } from '../workspace-submission/workspace/undo-checkpoint.mts';
import { WorkspaceSubmissionService } from '../workspace-submission.mts';
import { checkedScope, checkedObservation, checkedPath, buffersRequest, error, project } from './native.mts';

export * as discovery from './undo/discovery.mts';

export interface Request {
  scope: Scope;
  undoId: string;
  command: Command;
}
export type Command = {
  action: 'read' | 'defer' | 'cancelPending';
} | {
  action: 'prepare' | 'start';
  buffers: readonly Buffer[];
} | {
  action: 'resume' | 'rollbackDisk' | 'prepareRollback';
  buffers: readonly Buffer[];
  checkpointVersions: readonly UndoCheckpointVersion[];
} | {
  action: 'applyDisk' | 'reconcileDisk';
  path: string;
} | {
  action: 'prepareEditor';
  current: Observation;
} | {
  action: 'confirmEditor';
  actual: Observation;
};
const bufferShape: Shape = { kind: 'array', item: { kind: 'ref', resolve: () => BufferSerde.shape } };
const versions = {
  shape: {
    kind: 'array',
    item: { kind: 'ref', resolve: () => UndoCheckpointVersionSerde.shape },
  } as Shape,
  default: [],
};
export const CommandSerde = defineSerde<Command>({
  kind: 'enum',
  tag: 'action',
  denyUnknown: true,
  variants: [
    ...['read', 'defer', 'cancelPending'].map(name => ({ name, shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {},
      } as Shape })),
    ...['prepare', 'start'].map(name => ({
      name,
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { buffers: { shape: bufferShape } },
      } as Shape,
    })),
    ...['resume', 'rollbackDisk', 'prepareRollback'].map(name => ({
      name,
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { buffers: { shape: bufferShape }, checkpointVersions: versions },
      } as Shape,
    })),
    ...['applyDisk', 'reconcileDisk'].map(name => ({
      name,
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { path: { shape: { kind: 'string' } } },
      } as Shape,
    })),
    {
      name: 'prepareEditor',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { current: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } } },
      },
    },
    {
      name: 'confirmEditor',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { actual: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } } },
      },
    },
  ],
});
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    undoId: { shape: { kind: 'uuid' } },
    command: { shape: { kind: 'ref', resolve: () => CommandSerde.shape } },
  },
});

export interface Response {
  schemaVersion: number;
  originalScope: Scope;
  undoId: string;
  result: ApplicationResponse | null;
}
export const ResponseSerde = defineSerde<Response>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    originalScope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    undoId: { shape: { kind: 'uuid' } },
    result: { shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => ApplicationResponseSerde.shape },
      } },
  },
});

export async function execute(store: AppStore, request: Request): Promise<Response> {
  const { scope, undoId, command } = request, original = checkedScope(scope);
  if (undoId === '00000000-0000-0000-0000-000000000000' || undoId === original.operation) {
    throw new CommandError('InvalidInput');
  }
  const undoScope = { ...scope, operationId: undoId };
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const workspace = (buffers: readonly Buffer[]) => buffersRequest(original.workspaceResource, buffers);
  const via = async <T,>(body: () => Promise<T>): Promise<T> => {
    try {
      return await body();
    } catch (cause) {
      throw error(cause);
    }
  };
  const sourced = async <T,>(body: () => Promise<T>): Promise<T> => {
    try {
      return await body();
    } catch (cause) {
      throw sourceError(cause, original.conversation, original.workspaceResource, undoId, error);
    }
  };
  let saved;
  switch (command.action) {
    case 'read':
      saved = await via(() => service.readProposalUndo(original, undoId));
      break;
    case 'prepare': {
      const input = workspace(command.buffers);
      saved = await sourced(() => service.prepareProposalUndo(original, undoId, input));
      break;
    }
    case 'start': {
      const input = workspace(command.buffers);
      saved = await sourced(() => service.startProposalUndo(original, undoId, input));
      break;
    }
    case 'resume': {
      const input = workspace(command.buffers);
      saved = await sourced(() => service.resumeProposalUndoWithCheckpoints(original, undoId, input, command.checkpointVersions));
      break;
    }
    case 'prepareRollback': {
      const input = workspace(command.buffers);
      saved = await sourced(() => service.prepareProposalUndoRollbackWithCheckpoints(original, undoId, input, command.checkpointVersions));
      break;
    }
    case 'rollbackDisk': {
      const input = workspace(command.buffers);
      saved = await sourced(() => service.rollbackDiskProposalUndoWithCheckpoints(original, undoId, input, command.checkpointVersions));
      break;
    }
    case 'defer':
      saved = await via(() => service.deferProposalUndo(original, undoId));
      break;
    case 'cancelPending':
      saved = await via(() => service.cancelPendingProposalUndo(original, undoId));
      break;
    case 'applyDisk': {
      const path = checkedPath(command.path);
      saved = await sourced(() => service.applyDiskUndoFile(original, undoId, path));
      break;
    }
    case 'reconcileDisk': {
      const path = checkedPath(command.path);
      saved = await sourced(() => service.reconcileDiskUndoFile(original, undoId, path));
      break;
    }
    case 'confirmEditor': {
      const actual = checkedObservation(command.actual);
      saved = await via(() => service.confirmEditorUndo(original, undoId, actual));
      break;
    }
    case 'prepareEditor': {
      const current = checkedObservation(command.current);
      const admitted = await via(() => service.prepareEditorUndo(original, undoId, current));
      if (admitted.kind === 'Existing') {
        saved = admitted.value;
        break;
      }
      const edit = admitted.value;
      return {
        schemaVersion: 1,
        originalScope: scope,
        undoId,
        result: {
          kind: 'edit',
          schemaVersion: 1,
          scope: undoScope,
          expected: {
            path: edit.expected.path,
            sessionId: edit.expected.version.session_id,
            revision: edit.expected.version.revision,
            text: edit.expected.text,
          },
          text: edit.text,
        },
      };
    }
  }
  return {
    schemaVersion: 1,
    originalScope: scope,
    undoId,
    result: saved === null ? null : project(undoScope, saved.application),
  };
}

export async function find(store: AppStore, scope: Scope): Promise<Response | null> {
  let saved;
  try {
    saved = await WorkspaceSubmissionService.fromAppStore(store).findLatestProposalUndo(checkedScope(scope));
  } catch (cause) {
    throw error(cause);
  }
  if (saved === null)
    return null;
  const undoId = saved.application.operation_id;
  return {
    schemaVersion: 1,
    undoId,
    result: project({ ...scope, operationId: undoId }, saved.application),
    originalScope: scope,
  };
}

export async function agentWorkspaceProposalUndo(store: AppStore, request: Request): Promise<Response> {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
  return execute(store, request);
}

export async function agentFindWorkspaceProposalUndo(store: AppStore, scope: Scope): Promise<Response | null> {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
  return find(store, scope);
}
