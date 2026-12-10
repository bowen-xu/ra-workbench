// Original core/agent/writing_steering_recovery.rs, c54f796. Terminal input recovery is read-only.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {RecoveredInputSerde, SteerError, type RecoveredInput} from './steering-contract.mts';
import type {WorkspaceSubmissionService} from './workspace-submission.mts';
export interface RecoveryRequest {conversationId: string; manuscriptId: string; turnId: string}
export const RecoveryRequestSerde = defineSerde<RecoveryRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, manuscriptId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}}});
export interface RecoveryResponse {schemaVersion: number; conversationId: string; manuscriptId: string; turnId: string; inputs: readonly RecoveredInput[]}
export const RecoveryResponseSerde = defineSerde<RecoveryResponse>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, manuscriptId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, inputs: {shape: {kind: 'array', item: RecoveredInputSerde.shape}}}});
export async function read(service: WorkspaceSubmissionService, request: RecoveryRequest): Promise<RecoveryResponse> {
  let inputs; try {inputs = await service.recoverSteering(request.manuscriptId, {conversation_id: request.conversationId, turn_id: request.turnId});} catch (cause) {throw SteerError.from(cause);}
  return {schemaVersion: 1, conversationId: request.conversationId, manuscriptId: request.manuscriptId, turnId: request.turnId, inputs: inputs.map(input => ({inputId: input.input_id, text: input.text, userInput: input.user_input}))};
}
export const agentReadWorkspaceSteeringRecovery = read;
