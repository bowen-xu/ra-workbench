// Original agent/note_steering.rs, c54f796: steering retains the explicitly frozen Note source.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { UserInput } from '@research-assistant/agent-api';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { SteeringError, type SteeringScope } from '@research-assistant/agent-core/steering';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { Scope, ScopeSerde } from './note-scope.mts';
import { SteerError, RecoveredInputSerde, type RecoveredInput, type SteerResponse } from './steering-contract.mts';
import { validateRecord, Error as SubmissionError } from './note-submission.mts';
import { observeNoteSessionTargetFromStore, type NoteSessionTargetObservation } from '../notes/linked-source-questions.mts';
import {
  enqueueScopedSteering,
  recoverScopedSteering,
  verifyTurnSubmissionScope,
  type SteeringScopeAdapter,
} from './submission-pipeline/index.mts';

export interface SteerRequest {
  conversationId: string;
  scope: Scope;
  turnId: string;
  inputId: string;
  text: string;
  userInput: readonly UserInput[];
}
export const SteerRequestSerde = defineSerde<SteerRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    turnId: { shape: { kind: 'uuid' } },
    inputId: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
    userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, default: [] },
  },
});

export interface RecoveryRequest {
  conversationId: string;
  scope: Scope;
  turnId: string;
}
export const RecoveryRequestSerde = defineSerde<RecoveryRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    turnId: { shape: { kind: 'uuid' } },
  },
});

export interface RecoveryResponse {
  schemaVersion: number;
  conversationId: string;
  scope: Scope;
  turnId: string;
  inputs: readonly RecoveredInput[];
}
export const RecoveryResponseSerde = defineSerde<RecoveryResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    turnId: { shape: { kind: 'uuid' } },
    inputs: { shape: { kind: 'array', item: RecoveredInputSerde.shape } },
  },
});

async function observeSteeringTarget(store: AppStore, host: Scope, turn: SteeringScope): Promise<NoteSessionTargetObservation | undefined> {
  const resource = Scope.resource(host);
  if ([turn.conversation_id, turn.turn_id, resource.id()].some(isNilUuid)) {
    throw new SteeringError('Invalid');
  }
  try {
    return await observeNoteSessionTargetFromStore(store, { kind: resource.kind, id: resource.id() });
  } catch {
    throw new SteeringError('Unavailable');
  }
}
export const agentSteerNoteTurn = (store: AppStore, request: SteerRequest): Promise<SteerResponse> => steer(store, request);

function noteSteeringAdapter(
  host: Scope,
  turn: SteeringScope,
  observed?: NoteSessionTargetObservation,
): SteeringScopeAdapter {
  const resource = Scope.resource(host);
  return {
    async checkBinding(db: Connection): Promise<void> {
      if ([turn.conversation_id, turn.turn_id, resource.id()].some(isNilUuid)) {
        throw new SteeringError('Invalid');
      }
      await resource.checkBinding(db, turn.conversation_id, observed);
    },
    isUnboundError(cause: unknown): boolean {
      return cause instanceof SubmissionError && cause.kind === 'Unbound';
    },
    validateSubmissionRecord(record): void {
      validateRecord(record, resource);
    },
  };
}

export async function steer(store: AppStore, request: SteerRequest): Promise<SteerResponse> {
  const turn: SteeringScope = { conversation_id: request.conversationId, turn_id: request.turnId };
  try {
    const observed = await observeSteeringTarget(store, request.scope, turn);
    await enqueueScopedSteering(
      store,
      {
        scope: turn,
        input_id: request.inputId,
        text: request.text,
        user_input: request.userInput,
        skill_instructions: [],
      },
      noteSteeringAdapter(request.scope, turn, observed),
    );
  } catch (cause) {
    throw SteerError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: turn.conversation_id,
    turnId: turn.turn_id,
    inputId: request.inputId,
  };
}
export const agentReadNoteSteeringRecovery = (store: AppStore, request: RecoveryRequest): Promise<RecoveryResponse> => recover(store, request);

export async function recover(store: AppStore, request: RecoveryRequest): Promise<RecoveryResponse> {
  const turn: SteeringScope = { conversation_id: request.conversationId, turn_id: request.turnId };
  let inputs;
  try {
    const observed = await observeSteeringTarget(store, request.scope, turn);
    inputs = await recoverScopedSteering(store, turn, noteSteeringAdapter(request.scope, turn, observed));
  } catch (cause) {
    throw SteerError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: turn.conversation_id,
    scope: request.scope,
    turnId: turn.turn_id,
    inputs: inputs.map(input => ({
      inputId: input.input_id,
      text: input.text,
      userInput: input.user_input,
    })),
  };
}

export async function checkScope(db: Connection, host: Scope, turn: SteeringScope, observed?: NoteSessionTargetObservation): Promise<void> {
  return verifyTurnSubmissionScope(db, turn, noteSteeringAdapter(host, turn, observed));
}
