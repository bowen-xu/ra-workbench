// Original context_session/steering.rs: same-turn input and durable handoff proof under existing owners.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import type { UserInput } from '@research-assistant/agent-api';
import { SteeringError } from '@research-assistant/agent-core/steering';
import type { AppStore } from '../../storage/index.mts';
import { SqlImmediateFailure, SqlImmediateDiagnostic, type SqlImmediateReceipt } from '../../data-interface/sql-immediate/types.mts';
import type { SteeringHandoffIntent, SteeringHandoffHistory } from '../../data-interface/sql-immediate/steering-handoff.mts';
import type { FinishSteeringHandoff } from '../../data-interface/sql-immediate/steering-handoff-finish.mts';
import type { QueueEditScope } from '../../data-interface/sql-immediate/queue-edit/types.mts';
import { observeQueueScopeTargetFromStore, type QueueScopeTargetObservation } from '../../notes/linked-source-questions.mts';
import { CatalogMutationProofDto } from '../catalog-commands.mts';
import { SqliteSteeringStore } from '../repository/steering.mts';
import { SteerError, type SteerResponse } from '../steering-contract.mts';
import { prepare as prepareSkillSteering, confirmSkillResources } from '../skills/steering.mts';
import { Error } from './error.mts';
import { checkConversation } from './index.mts';

export interface HandoffScope {
  conversationId: string;
  expectedEpoch: string | null;
}

export interface HandoffItem {
  intent: SteeringHandoffIntent;
  proof: CatalogMutationProofDto;
  history: SteeringHandoffHistory;
}

export interface HandoffPage {
  schemaVersion: number;
  conversationId: string;
  epoch: string;
  items: HandoffItem[];
}

export interface HandoffResolution {
  status: string;
  proof: CatalogMutationProofDto | null;
}
export const HandoffScopeSerde = defineSerde<HandoffScope>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    expectedEpoch: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});
const workerFailure = (operation: string, phase: string, writing: boolean): SqlImmediateFailure => new SqlImmediateFailure(writing ? 'Unknown' : 'RecoveryRequired', SqlImmediateDiagnostic.forOperation(operation, undefined, phase, 'handoff_worker_failed'));

async function observeHandoffScopeTarget(store: AppStore, scope: QueueEditScope, operation: string, phase: string): Promise<QueueScopeTargetObservation | undefined> {
  if (scope.kind !== 'note' && scope.kind !== 'readingNote')
    return undefined;
  try {
    return await observeQueueScopeTargetFromStore(store, { kind: scope.kind, resourceId: scope.resourceId });
  } catch {
    throw new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, phase, 'handoff_scope_unavailable'));
  }
}

function proof(conversation: string, receipt: SqlImmediateReceipt, family: string): CatalogMutationProofDto {
  return CatalogMutationProofDto.new({
    operation_id: receipt.operationId,
    conversation_id: conversation,
    epoch: receipt.epoch,
    sql_fence: receipt.sqlFence.position,
    replayed: receipt.replayed,
  }, family);
}
export const agentReadSteeringHandoffResolution = (store: AppStore, request: FinishSteeringHandoff) => readHandoffResolution(store, request);

export async function readHandoffResolution(store: AppStore, request: FinishSteeringHandoff): Promise<HandoffResolution> {
  let result;
  try {
    result = await store.sharedAgentConnection().inspectSteeringHandoffResolution(request);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerFailure(request.intent.operationId, 'steering-handoff-resolution', false);
  }
  if (result.kind === 'unconfirmed')
    return { status: 'unconfirmed', proof: null };
  const family = result.kind === 'finished' ? 'agent.steering.handoff.finish' : result.kind === 'released' ? 'agent.steering.handoff.release' : 'agent.steering.handoff.cancel';
  return {
    status: result.kind,
    proof: proof(request.intent.conversationId, result.receipt, family),
  };
}
export const agentReadSteeringHandoffs = (store: AppStore, request: HandoffScope) => readHandoffs(store, request);

export async function readHandoffs(store: AppStore, request: HandoffScope): Promise<HandoffPage> {
  let result;
  try {
    result = await store.sharedAgentConnection().inspectSteeringHandoffs(request.conversationId, request.expectedEpoch);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerFailure(request.conversationId, 'steering-handoff-status', false);
  }
  const [epoch, rows] = result;
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    epoch,
    items: rows.map(row => ({
      intent: row.intent,
      history: row.history,
      proof: proof(request.conversationId, row.receipt, 'agent.steering.handoff.prepare'),
    })),
  };
}
export const agentPrepareSteeringHandoff = (store: AppStore, request: SteeringHandoffIntent) => prepareHandoff(store, request);

export async function prepareHandoff(store: AppStore, request: SteeringHandoffIntent): Promise<CatalogMutationProofDto> {
  request.identity();
  const observed = await observeHandoffScopeTarget(store, request.scope, request.operationId, 'steering-handoff-authorize');
  let receipt;
  try {
    receipt = await store.sharedAgentConnection().prepareSteeringHandoff(request, observed);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerFailure(request.operationId, 'steering-handoff-prepare', true);
  }
  return proof(request.conversationId, receipt, 'agent.steering.handoff.prepare');
}
export const agentFinishSteeringHandoff = (store: AppStore, request: FinishSteeringHandoff) => finishHandoff(store, request);

export async function finishHandoff(store: AppStore, request: FinishSteeringHandoff): Promise<CatalogMutationProofDto> {
  const operation = request.operationId();
  const observed = await observeHandoffScopeTarget(store, request.intent.scope, operation, 'steering-handoff-authorize');
  let receipt;
  try {
    receipt = await store.sharedAgentConnection().finishSteeringHandoff(request, observed);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, 'steering-handoff-finish', true);
  }
  return proof(request.intent.conversationId, receipt, 'agent.steering.handoff.finish');
}
export const agentReleaseSteeringHandoff = (store: AppStore, request: FinishSteeringHandoff) => releaseHandoff(store, request);

export async function releaseHandoff(store: AppStore, request: FinishSteeringHandoff): Promise<CatalogMutationProofDto> {
  const operation = request.releaseOperationId();
  const observed = await observeHandoffScopeTarget(store, request.intent.scope, operation, 'steering-handoff-authorize');
  let receipt;
  try {
    receipt = await store.sharedAgentConnection().releaseSteeringHandoff(request, observed);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, 'steering-handoff-release', true);
  }
  return proof(request.intent.conversationId, receipt, 'agent.steering.handoff.release');
}
export const agentCancelUnregisteredSteeringHandoff = (store: AppStore, request: FinishSteeringHandoff) => cancelUnregisteredHandoff(store, request);

export async function cancelUnregisteredHandoff(store: AppStore, request: FinishSteeringHandoff): Promise<CatalogMutationProofDto> {
  const operation = request.cancelOperationId();
  const observed = await observeHandoffScopeTarget(store, request.intent.scope, operation, 'steering-handoff-authorize');
  let receipt;
  try {
    receipt = await store.sharedAgentConnection().cancelUnregisteredSteeringHandoff(request, observed);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, 'steering-handoff-cancel', true);
  }
  return proof(request.intent.conversationId, receipt, 'agent.steering.handoff.cancel');
}

export interface Request {
  conversationId: string;
  turnId: string;
  inputId: string;
  text: string;
  userInput: readonly UserInput[];
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    inputId: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
    userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, default: [] },
  },
});
export const agentSteerContextTurn = (store: AppStore, request: Request) => steer(store, request);

export async function steer(store: AppStore, request: Request): Promise<SteerResponse> {
  const scope = { conversation_id: request.conversationId, turn_id: request.turnId };
  try {
    const confirmed = await confirmSkillResources(store, { user_input: request.userInput });
    await new SqliteSteeringStore(store.sharedAgentConnection()).enqueueWithResources({
      scope,
      input_id: request.inputId,
      text: request.text,
      user_input: request.userInput,
      skill_instructions: [],
    }, async (db) => {
      try {
        await checkConversation(db, scope.conversation_id);
      } catch (cause) {
        throw new SteeringError(cause instanceof Error && cause.kind === 'ConversationUnavailable' ? 'Closed' : 'Unavailable');
      }
    }, (db, input) => prepareSkillSteering(db, store, input, confirmed));
  } catch (cause) {
    if (!(cause instanceof SteeringError))
      throw cause;
    throw SteerError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: scope.conversation_id,
    turnId: scope.turn_id,
    inputId: request.inputId,
  };
}
