// Original restoration.rs: separate compensation authority, independent of apply response.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../storage/index.mts';
import type { ApplicationScope } from '../repository/proposal-applications.mts';
import { ScopeSerde, ObservationSerde, ResponseSerde as ApplicationResponseSerde, type Scope, type Observation, type Response as ApplicationResponse } from '../workspace-application-commands.mts';
import { UndoCheckpointVersionSerde, type UndoCheckpointVersion } from '../workspace-submission/workspace/undo-checkpoint.mts';
import { WorkspaceSubmissionService } from '../workspace-submission.mts';
import { Error as CommandError, sourceError } from '../workspace-commands.mts';
import { checkedScope, checkedObservation, checkedPath, error, project } from './native.mts';

export type Request = {
  action: 'read';
  scope: Scope;
  path: string;
} | {
  action: 'prepare';
  scope: Scope;
  restoreId: string;
  current: Observation;
  checkpointVersion: UndoCheckpointVersion | null;
} | {
  action: 'confirm';
  scope: Scope;
  restoreId: string;
  actual: Observation;
};
export const RequestSerde = defineSerde<Request>({
  kind: 'enum',
  tag: 'action',
  denyUnknown: true,
  variants: [
    {
      name: 'read',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
          path: { shape: { kind: 'string' } },
        },
      },
    },
    {
      name: 'prepare',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
          restoreId: { shape: { kind: 'uuid' } },
          current: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } },
          checkpointVersion: {
            shape: {
              kind: 'option',
              item: { kind: 'ref', resolve: () => UndoCheckpointVersionSerde.shape },
            },
            default: null,
          },
        },
      },
    },
    {
      name: 'confirm',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
          restoreId: { shape: { kind: 'uuid' } },
          actual: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } },
        },
      },
    },
  ],
});

export interface Restoration {
  id: string;
  sessionId: string;
  expectedRevision: string;
  resultRevision: string | null;
}
export const RestorationSerde = defineSerde<Restoration>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    id: { shape: { kind: 'uuid' } },
    sessionId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'uuid' } },
    resultRevision: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});
export type Response = {
  kind: 'state';
  schemaVersion: number;
  application: ApplicationResponse;
  path: string;
  restoration: Restoration | null;
} | {
  kind: 'edit';
  schemaVersion: number;
  scope: Scope;
  restoreId: string;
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
          application: { shape: { kind: 'ref', resolve: () => ApplicationResponseSerde.shape } },
          path: { shape: { kind: 'string' } },
          restoration: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => RestorationSerde.shape } } },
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
          restoreId: { shape: { kind: 'uuid' } },
          expected: { shape: { kind: 'ref', resolve: () => ObservationSerde.shape } },
          text: { shape: { kind: 'string' } },
        },
      },
    },
  ],
});
export const execute = (store: AppStore, request: Request): Promise<Response> => executeFor(store, request, null);

export async function executeFor(store: AppStore, request: Request, original: ApplicationScope | null): Promise<Response> {
  const scope = { ...request.scope }, checked = checkedScope(scope);
  if (original !== null && (original.conversation !== checked.conversation || original.workspaceResource !== checked.workspaceResource || original.proposal !== checked.proposal || original.operation === checked.operation)) {
    throw new CommandError('InvalidInput');
  }
  const service = WorkspaceSubmissionService.fromAppStore(store);
  const via = async <T,>(body: () => Promise<T>): Promise<T> => {
    try {
      return await body();
    } catch (cause) {
      throw error(cause);
    }
  };
  let path: string;
  switch (request.action) {
    case 'read':
      path = checkedPath(request.path);
      break;
    case 'prepare': {
      if (request.restoreId === '00000000-0000-0000-0000-000000000000' || request.restoreId === checked.operation || original !== null && request.restoreId === original.operation) {
        throw new CommandError('InvalidInput');
      }
      const current = checkedObservation(request.current);
      path = current.path;
      let admitted;
      try {
        admitted = original === null ? await service.prepareEditorRestorationWithCheckpoint(checked, request.restoreId, current, request.checkpointVersion) : await service.prepareUndoEditorRestorationWithCheckpoint(original, checked.operation, request.restoreId, current, request.checkpointVersion);
      } catch (cause) {
        throw sourceError(cause, checked.conversation, checked.workspaceResource, checked.operation, error);
      }
      if (admitted.kind === 'Dispatch') {
        const edit = admitted.value;
        return {
          kind: 'edit',
          schemaVersion: 1,
          scope,
          restoreId: edit.operation,
          expected: {
            path: edit.expected.path,
            sessionId: edit.expected.version.session_id,
            revision: edit.expected.version.revision,
            text: edit.expected.text,
          },
          text: edit.text,
        };
      }
      break;
    }
    case 'confirm': {
      if (request.restoreId === '00000000-0000-0000-0000-000000000000' || request.restoreId === checked.operation || original !== null && request.restoreId === original.operation) {
        throw new CommandError('InvalidInput');
      }
      const actual = checkedObservation(request.actual);
      path = actual.path;
      if (original === null) {
        await via(() => service.confirmEditorRestoration(checked, request.restoreId, actual));
      } else {
        await via(() => service.confirmUndoEditorRestoration(original, checked.operation, request.restoreId, actual));
      }
      break;
    }
  }
  const [saved, restoration] = original === null ? await via(() => service.readEditorRestoration(checked, path)) : await via(async () => {
    const [undo, restoration] = await service.readUndoEditorRestoration(original, checked.operation, path);
    return [undo.application, restoration] as const;
  });
  return {
    kind: 'state',
    schemaVersion: 1,
    application: project(scope, saved),
    path,
    restoration: restoration === null ? null : {
      id: restoration.id,
      sessionId: restoration.expected.session_id,
      expectedRevision: restoration.expected.revision,
      resultRevision: restoration.result_revision,
    },
  };
}

export async function agentWorkspaceEditorRestoration(store: AppStore, request: Request): Promise<Response> {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
  return execute(store, request);
}
