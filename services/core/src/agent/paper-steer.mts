// Original agent/paper_steer.rs, c54f796: same-turn admission rechecks the exact active paper binding.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {UserInput} from '@research-assistant/agent-api';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {SteeringError, type SteeringScope} from '@research-assistant/agent-core/steering';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {SqliteSteeringStore} from './repository/steering.mts';
import {SteerError, type SteerResponse} from './steering-contract.mts';
import {prepare, confirmSkillResources} from './skills/steering.mts';
export interface SteerRequest {conversationId: string; paperId: string; turnId: string; inputId: string; text: string; userInput: readonly UserInput[]}
export const SteerRequestSerde = defineSerde<SteerRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, turnId: {shape: {kind: 'uuid'}}, inputId: {shape: {kind: 'uuid'}}, text: {shape: {kind: 'string'}}, userInput: {shape: {kind: 'array', item: UserInputSerde.shape}, default: []}}});
export const agentSteerPaperTurn = (store: AppStore, request: SteerRequest): Promise<SteerResponse> => steer(store, request);
export async function steer(store: AppStore, request: SteerRequest): Promise<SteerResponse> {
  if (rustTrim(request.paperId) === '' || Buffer.byteLength(request.paperId) > 256 || request.paperId.includes('\0')) throw new SteerError('Invalid');
  const scope: SteeringScope = {conversation_id: request.conversationId, turn_id: request.turnId};
  try {const confirmed = await confirmSkillResources(store, {user_input: request.userInput}); await new SqliteSteeringStore(store.sharedAgentConnection()).enqueueWithResources({scope, input_id: request.inputId, text: request.text, user_input: request.userInput, skill_instructions: []}, db => checkScope(db, scope, request.paperId), (db, input) => prepare(db, store, input, confirmed));} catch (cause) {throw SteerError.from(cause);}
  return {schemaVersion: 1, conversationId: request.conversationId, turnId: request.turnId, inputId: request.inputId};
}
async function checkScope(db: Connection, scope: SteeringScope, paper: string): Promise<void> {let allowed; try {allowed = (await db.get("select exists(select 1 from agent_submissions s join agent_conversations c on c.id=s.conversation_id join agent_conversation_bindings b on b.conversation_id=c.id where s.turn_id=?1 and s.conversation_id=?2 and c.archived=0 and b.resource_id=?3) as allowed", [scope.turn_id, scope.conversation_id, paper]))?.allowed;} catch {throw new SteeringError('Unavailable');} if (!Boolean(allowed)) throw new SteeringError('Closed');}
