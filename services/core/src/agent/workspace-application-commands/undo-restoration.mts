// Original undo_restoration.rs: independently checked original application and undo identity.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../storage/index.mts';
import { ScopeSerde, type Scope } from '../workspace-application-commands.mts';
import { Error as CommandError } from '../workspace-commands.mts';
import { checkedScope } from './native.mts';
import * as restoration from './restoration.mts';

export interface Request {
  originalScope: Scope;
  request: restoration.Request;
}

export interface Response {
  originalScope: Scope;
  result: restoration.Response;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    originalScope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    request: { shape: { kind: 'ref', resolve: () => restoration.RequestSerde.shape } },
  },
});
export const ResponseSerde = defineSerde<Response>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    originalScope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    result: { shape: { kind: 'ref', resolve: () => restoration.ResponseSerde.shape } },
  },
});

export async function execute(store: AppStore, request: Request): Promise<Response> {
  const original = checkedScope(request.originalScope);
  const result = await restoration.executeFor(store, request.request, original);
  return { originalScope: request.originalScope, result };
}

export async function agentWorkspaceUndoEditorRestoration(store: AppStore, request: Request): Promise<Response> {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
  return execute(store, request);
}
