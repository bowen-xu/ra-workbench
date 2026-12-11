// Original agent/queue_contract.rs, c54f796: wire edits lower to the unique shared InputQueue.
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { UserInput } from '@research-assistant/agent-api';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import type { ConversationBinding } from '@research-assistant/agent-core/conversation';
import { ConversationBindingSerde } from '@research-assistant/agent-core/conversation';
import type { InputQueue, QueueEdit } from '@research-assistant/agent-core/input-queue';
import { QueueStorageError as RepositoryError } from './repository/input-queue/error.mts';
import { QueueStorageError } from './queue-contract/storage.mts';

export { QueueStorageError };
export { failure } from './queue-contract/storage.mts';
export { editStatus, type EditStatusResponse } from './queue-contract/status.mts';
export { executeEdit, readEditStatus, workerFailure } from './queue-contract/operation.mts';
export type Edit = {
  type: 'restore';
  inputId: string;
  sourceInputId: string;
  index: bigint;
  text: string;
  userInput: readonly UserInput[];
} | {
  type: 'add' | 'update';
  inputId: string;
  text: string;
  userInput: readonly UserInput[];
} | {
  type: 'remove' | 'pauseInput' | 'resumeInput';
  inputId: string;
} | {
  type: 'reorder';
  inputIds: readonly string[];
} | {
  type: 'pause' | 'resume';
};
const uuid: Shape = { kind: 'uuid' };
const text: Shape = { kind: 'string' };
const inputFields = {
  inputId: { shape: uuid },
  text: { shape: text },
  userInput: { shape: { kind: 'array', item: UserInputSerde.shape } as Shape, default: [] },
};
export const EditSerde = defineSerde<Edit>({
  kind: 'enum',
  tag: 'type',
  denyUnknown: true,
  variants: [
    {
      name: 'restore',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          ...inputFields,
          sourceInputId: { shape: uuid },
          index: { shape: { kind: 'usize' } },
        },
      },
    },
    ...['add', 'update'].map(name => ({ name, shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: inputFields,
      } as Shape })),
    ...['remove', 'pauseInput', 'resumeInput'].map(name => ({
      name,
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { inputId: { shape: uuid } },
      } as Shape,
    })),
    {
      name: 'reorder',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { inputIds: { shape: { kind: 'array', item: uuid } } },
      },
    },
    ...['pause', 'resume'].map(name => ({ name, shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {},
      } as Shape })),
  ],
});

export function intoQueueEdit(edit: Edit): QueueEdit {
  switch (edit.type) {
    case 'restore': return {
      kind: 'restore',
      input: {
        id: edit.inputId,
        text: edit.text,
        userInput: edit.userInput,
        origin: null,
      },
      sourceId: edit.sourceInputId,
      index: edit.index,
      paused: false,
    };
    case 'add': return {
      kind: 'add',
      input: {
        id: edit.inputId,
        text: edit.text,
        userInput: edit.userInput,
        origin: null,
      },
    };
    case 'update': return {
      kind: 'update',
      id: edit.inputId,
      text: edit.text,
      userInput: edit.userInput,
    };
    case 'remove':
    case 'pauseInput':
    case 'resumeInput': return { kind: edit.type, id: edit.inputId };
    case 'reorder':
      if (edit.inputIds.length > 64)
        throw new CommandError('Invalid');
      return { kind: 'reorder', ids: edit.inputIds };
    case 'pause':
    case 'resume': return { kind: edit.type };
  }
}

export class CommandError extends Error {
  constructor(readonly kind: 'Storage' | 'Invalid' | 'Conflict' | 'Busy' | 'Paused' | 'Capacity' | 'Closed' | 'Corrupt' | 'Unavailable', readonly detail: QueueStorageError | null = null) {
    super(kind);
    this.name = 'QueueCommandError';
  }
  static from(error: unknown): CommandError {
    if (!(error instanceof RepositoryError))
      throw error;
    return new CommandError(error.kind === 'Queue' ? error.queueError!.code : error.kind === 'Storage' ? 'Unavailable' : error.kind);
  }
  toJSON(): JsonValue {
    return this.kind === 'Storage' ? {
      code: 'QUEUE_STORAGE_FAILURE',
      ...(this.detail!.toJSON() as Record<string, JsonValue>),
    } : { code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1) };
  }
}

export interface Input {
  inputId: string;
  paused: boolean;
  text: string;
  userInput: readonly UserInput[];
  origin: ConversationBinding | null;
}

export interface QueueState {
  schemaVersion: number;
  conversationId: string;
  revision: bigint;
  paused: boolean;
  preparingInputId: string | null;
  inputs: readonly Input[];
}

export function state(queue: InputQueue): QueueState {
  if (queue.revision() > 9007199254740991n) {
    throw new CommandError('Corrupt');
  }
  return {
    schemaVersion: 1,
    conversationId: queue.conversationId(),
    revision: queue.revision(),
    paused: queue.paused(),
    preparingInputId: queue.preparing(),
    inputs: queue.inputs().map(input => ({
      paused: queue.inputPaused(input.id),
      userInput: input.userInput,
      inputId: input.id,
      text: input.text,
      origin: input.origin,
    })),
  };
}
const inputSerde = defineSerde<Input>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: false,
    fields: {
      inputId: { shape: { kind: 'uuid' } },
      paused: { shape: { kind: 'option', item: { kind: 'bool' } }, skipNone: true },
      text: { shape: { kind: 'string' } },
      userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, skipEmpty: true },
      origin: { shape: { kind: 'option', item: ConversationBindingSerde.shape }, skipNone: true },
    },
  },
  encode(value) {
    if (typeof value !== 'object' || value === null || !('paused' in value) || typeof value.paused !== 'boolean') {
      throw new TypeError('queue input required');
    }
    return { ...value, paused: value.paused ? true : null };
  },
  decode() {
    throw new Error('queue input is serialize-only');
  },
});

export function queueStateWire(queue: QueueState): Readonly<Record<string, JsonValue>> {
  const value = decodeJsonValue(QueueStateSerde.encode(queue));
  if (!isJsonObject(value)) {
    throw new TypeError('queue state must encode an object');
  }
  return value;
}
export const QueueStateSerde = defineSerde<QueueState>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: false,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      conversationId: { shape: { kind: 'uuid' } },
      revision: { shape: { kind: 'u64' } },
      paused: { shape: { kind: 'bool' } },
      preparingInputId: { shape: { kind: 'option', item: { kind: 'uuid' } } },
      inputs: { shape: { kind: 'array', item: inputSerde.shape } },
    },
  },
  encode(value) {
    return value;
  },
  decode() {
    throw new Error('queue state is serialize-only');
  },
});

export interface Confirmation {
  inputId: string;
  expectedRevision: bigint;
}
export const ConfirmationSerde = defineSerde<Confirmation>({
  kind: 'struct',
  denyUnknown: true,
  fields: { inputId: { shape: uuid }, expectedRevision: { shape: { kind: 'u64' } } },
});
