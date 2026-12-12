// Original agent/workspace_queue, c54f796: user edits cannot prepare or execute.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import { QueueEditIntent } from '../data-interface/sql-immediate/queue-edit/types.mts';
import * as contract from './queue-contract.mts';
import type { WorkspaceSubmissionService } from './workspace-submission.mts';

export { CommandError, EditSerde } from './queue-contract.mts';
export type { Edit } from './queue-contract.mts';

export interface ReadRequest {
  conversationId: string;
  resourceId: string;
}
export const ReadRequestSerde = defineSerde<ReadRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { conversationId: { shape: { kind: 'uuid' } }, resourceId: { shape: { kind: 'uuid' } } },
});

export class EditRequest {
  constructor(readonly conversationId: string, readonly resourceId: string, readonly requestId: string, readonly expectedRevision: bigint, readonly expectedEpoch: string | null, readonly edit: contract.Edit) { }
  intoIntent(): QueueEditIntent {
    const nil = '00000000-0000-0000-0000-000000000000';
    if ([this.conversationId, this.resourceId, this.requestId, this.expectedEpoch].includes(nil) || this.expectedRevision >= 9007199254740991n) {
      throw new contract.CommandError('Invalid');
    }
    return new QueueEditIntent(this.conversationId, this.requestId, this.expectedRevision, this.expectedEpoch, { kind: 'workspace', resourceId: this.resourceId }, contract.intoQueueEdit(this.edit));
  }
}
export const EditRequestSerde = defineSerde<EditRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      conversationId: { shape: { kind: 'uuid' } },
      resourceId: { shape: { kind: 'uuid' } },
      requestId: { shape: { kind: 'uuid' } },
      expectedRevision: { shape: { kind: 'u64' } },
      expectedEpoch: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
      edit: { shape: contract.EditSerde.shape },
    },
  },
  decode(value) {
    const v = value as EditRequest;
    return new EditRequest(v.conversationId, v.resourceId, v.requestId, v.expectedRevision, v.expectedEpoch, v.edit);
  },
  encode(value) {
    return value;
  },
});

export interface QueueResponse {
  resourceId: string;
  queue: contract.QueueState;
}
export const QueueResponseSerde = defineSerde<QueueResponse>({
  kind: 'custom',
  read() {
    throw new Error('workspace queue response is serialize-only');
  },
  write(value) {
    const response = value as QueueResponse;
    return { resourceId: response.resourceId, ...contract.queueStateWire(response.queue) };
  },
});

export function response(queue: InputQueue, resourceId: string): QueueResponse {
  return { resourceId, queue: contract.state(queue) };
}

export async function agentReadWorkspaceInputQueue(service: WorkspaceSubmissionService, request: ReadRequest): Promise<QueueResponse> {
  let queue;
  try {
    queue = await service.readInputQueue(request.resourceId, request.conversationId);
  } catch (cause) {
    throw contract.CommandError.from(cause);
  }
  return response(queue, request.resourceId);
}

export async function edit(service: WorkspaceSubmissionService, request: EditRequest): Promise<QueueResponse> {
  const intent = request.intoIntent();
  let queue;
  try {
    queue = await service.editInputQueueIntent(intent);
  } catch (cause) {
    throw contract.failure(intent, cause);
  }
  return response(queue, request.resourceId);
}

export async function editStatus(service: WorkspaceSubmissionService, request: EditRequest): Promise<contract.EditStatusResponse> {
  const intent = request.intoIntent();
  let status;
  try {
    status = await service.readInputQueueEditStatus(intent);
  } catch (cause) {
    throw contract.failure(intent, cause);
  }
  return contract.editStatus(intent, status);
}
export const agentEditWorkspaceInputQueue = edit;
export const agentReadWorkspaceInputQueueEditStatus = editStatus;
