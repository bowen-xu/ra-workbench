// Original core/agent/turn_commands.rs, c54f796. Cancellation acknowledgement is not a terminal commit.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import type { ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import { OwnedTask } from '../runtime-plugins/native/owned-task.mts';
import type { AgentSessionService } from './service.mts';
import type { AgentTaskRegistry } from './tasks.mts';
import type { WorkspaceSubmissionService } from './workspace-submission.mts';

export interface InterruptRequest {
  conversationId: string;
  turnId: string;
}
export const InterruptRequestSerde = defineSerde<InterruptRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { conversationId: { shape: { kind: 'uuid' } }, turnId: { shape: { kind: 'uuid' } } },
});

export interface InterruptResponse {
  schemaVersion: number;
  conversationId: string;
  turnId: string;
  cancellationRequested: boolean;
}
export const InterruptResponseSerde = defineSerde<InterruptResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    cancellationRequested: { shape: { kind: 'bool' } },
  },
});

export class InterruptError extends Error {
  readonly kind = 'Unavailable';
  constructor() {
    super('Unavailable');
  }
  toJSON(): string {
    return 'unavailable';
  }
}
export const InterruptErrorSerde = defineSerde<InterruptError>({
  kind: 'custom',
  read() {
    throw new Error('interrupt error is serialize-only');
  },
  write() {
    return 'unavailable';
  },
});

export interface TaskObservationRequest {
  conversationId: string;
  turnId: string;
  runId: string;
}
export const TaskObservationRequestSerde = defineSerde<TaskObservationRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    runId: { shape: { kind: 'uuid' } },
  },
});
export type TaskStatus = {
  type: 'pending';
} | {
  type: 'settled';
} | {
  type: 'finished';
  completion: 'completed' | 'canceled' | 'failed' | 'recoveryRequired';
  diagnostic: ToolOutcomeDiagnostic | null;
} | {
  type: 'unavailable';
};
const diagnosticShape = {
  kind: 'custom',
  read() {
    throw new Error('task observation is serialize-only');
  },
  write(value: unknown) {
    return (value as ToolOutcomeDiagnostic).toJSON();
  },
} as const;
export const TaskStatusSerde = defineSerde<TaskStatus>({
  kind: 'enum',
  tag: 'type',
  variants: [
    {
      name: 'pending',
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: 'settled',
      shape: { kind: 'unit' },
      unit: true,
    },
    {
      name: 'finished',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          completion: { shape: { kind: 'string' } },
          diagnostic: { shape: { kind: 'option', item: diagnosticShape } },
        },
      },
    },
    {
      name: 'unavailable',
      shape: { kind: 'unit' },
      unit: true,
    },
  ],
});

export interface TaskObservationResponse {
  schemaVersion: number;
  conversationId: string;
  turnId: string;
  runId: string;
  status: TaskStatus;
}
export const TaskObservationResponseSerde = defineSerde<TaskObservationResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    runId: { shape: { kind: 'uuid' } },
    status: { shape: TaskStatusSerde.shape },
  },
});

export class TaskObservationError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'Unavailable') {
    super(kind);
  }
  toJSON(): string {
    return this.kind[0]!.toLowerCase() + this.kind.slice(1);
  }
}
export const TaskObservationErrorSerde = defineSerde<TaskObservationError>({
  kind: 'custom',
  read() {
    throw new Error('task observation error is serialize-only');
  },
  write(value) {
    return (value as TaskObservationError).toJSON();
  },
});

export async function observeTask(tasks: AgentTaskRegistry, request: TaskObservationRequest): Promise<TaskObservationResponse> {
  if (isNilUuid(request.conversationId) || isNilUuid(request.turnId) || isNilUuid(request.runId)) {
    throw new TaskObservationError('InvalidInput');
  }
  let receipt;
  try {
    receipt = tasks.findReceipt(request.conversationId as ConversationId, request.runId);
  } catch {
    throw new TaskObservationError('Unavailable');
  }
  if (receipt?.turnId() !== request.turnId)
    receipt = null;
  let status: TaskStatus;
  if (receipt === null) {
    status = { type: 'unavailable' };
  } else if (!receipt.isFinished()) {
    status = { type: 'pending' };
  } else {
    const result = await receipt.observe();
    const completion = {
      Completed: 'completed',
      Canceled: 'canceled',
      Failed: 'failed',
      RecoveryRequired: 'recoveryRequired',
    } as const;
    status = {
      type: 'finished',
      completion: completion[result.completion],
      diagnostic: result.diagnostic,
    };
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    turnId: request.turnId,
    runId: request.runId,
    status,
  };
}

export async function observeTaskWithPersistence(service: AgentSessionService, request: TaskObservationRequest): Promise<TaskObservationResponse> {
  const response = await observeTask(service.tasks(), request);
  if (response.status.type === 'unavailable') {
    let receipt;
    try {
      receipt = service.tasks().findReceipt(response.conversationId as ConversationId, response.runId);
    } catch {
      throw new TaskObservationError('Unavailable');
    }
    if (receipt !== null)
      return response;
    const database = service.taskSettlementDatabase();
    if (database !== null) {
      const worker = new OwnedTask(() => database.inspectTaskRunSettlement(response.conversationId, response.turnId, response.runId));
      let settled;
      try {
        settled = await worker.take();
      } catch {
        throw new TaskObservationError('Unavailable');
      }
      if (settled)
        response.status = { type: 'settled' };
    }
  }
  return response;
}
export const agentObserveTask = observeTaskWithPersistence;

export function interrupt(tasks: AgentTaskRegistry, request: InterruptRequest): InterruptResponse {
  let cancellationRequested;
  try {
    cancellationRequested = tasks.cancelTurn(request.conversationId as ConversationId, request.turnId);
  } catch {
    throw new InterruptError();
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    turnId: request.turnId,
    cancellationRequested,
  };
}

export function finishInterrupt(tasks: AgentTaskRegistry, request: InterruptRequest, paused: {
  ok: true;
  value: boolean;
} | {
  ok: false;
  error: unknown;
}): InterruptResponse {
  const response = interrupt(tasks, request);
  if (!paused.ok)
    throw new InterruptError();
  return response;
}

export async function agentInterruptTurn(service: AgentSessionService, queues: WorkspaceSubmissionService, request: InterruptRequest): Promise<InterruptResponse> {
  let paused: Parameters<typeof finishInterrupt>[2];
  try {
    paused = {
      ok: true,
      value: await queues.pauseQueueForTurn(request.conversationId, request.turnId),
    };
  } catch (error) {
    paused = { ok: false, error };
  }
  return finishInterrupt(service.tasks(), request, paused);
}
