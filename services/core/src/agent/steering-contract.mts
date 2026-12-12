// Original agent/steering_contract.rs, c54f796: same-turn text receipts and finite errors.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { UserInput } from '@research-assistant/agent-api';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { SteeringError } from '@research-assistant/agent-core/steering';
import { TaskKindSerde, type TaskKind } from '@research-assistant/agent-core/protocol';

export class SteerError extends Error {
  constructor(readonly kind: 'Invalid' | 'Conflict' | 'ExpectedTurnMismatch' | 'NotSteerable' | 'Closed' | 'Capacity' | 'Unavailable', readonly detail: {
    actualTurnId: string;
  } | {
    taskKind: TaskKind;
  } | null = null) {
    super(kind);
  }
  static from(error: unknown): SteerError {
    if (!(error instanceof SteeringError))
      throw error;
    return new SteerError(error.code, error.code === 'ExpectedTurnMismatch' ? { actualTurnId: error.actualTurnId! } : error.code === 'NotSteerable' ? { taskKind: error.taskKind! } : null);
  }
  toJSON(): JsonValue {
    const code = this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
    return {
      code,
      ...(this.kind === 'ExpectedTurnMismatch' ? { actualTurnId: (this.detail as {
          actualTurnId: string;
        }).actualTurnId } : this.kind === 'NotSteerable' ? { taskKind: decodeJsonValue(TaskKindSerde.encode((this.detail as {
          taskKind: TaskKind;
        }).taskKind)) } : {}),
    };
  }
}

export interface SteerResponse {
  schemaVersion: number;
  conversationId: string;
  turnId: string;
  inputId: string;
}
export const SteerResponseSerde = defineSerde<SteerResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    inputId: { shape: { kind: 'uuid' } },
  },
});

export interface RecoveredInput {
  inputId: string;
  text: string;
  userInput: readonly UserInput[];
}
export const RecoveredInputSerde = defineSerde<RecoveredInput>({
  kind: 'custom',
  read() {
    throw new Error('recovered input is serialize-only');
  },
  write(value) {
    const input = value as RecoveredInput;
    return {
      inputId: input.inputId,
      text: input.text,
      ...(input.userInput.length === 0 ? {} : { userInput: input.userInput.map(item => decodeJsonValue(UserInputSerde.encode(item))) }),
    };
  },
});
