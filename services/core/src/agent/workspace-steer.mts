// Original core/agent/workspace_steer, Workbench c54f796. Same-turn admission accepts no execution override.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import type { UserInput } from '@research-assistant/agent-api';
import { SteerError, type SteerResponse } from './steering-contract.mts';
import type { WorkspaceSubmissionService } from './workspace-submission.mts';

export { SteerError, SteerResponseSerde, type SteerResponse } from './steering-contract.mts';

export interface SteerRequest {
  conversationId: string;
  resourceId: string;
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
    resourceId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    inputId: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
    userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, default: [] },
  },
});

export async function steer(service: WorkspaceSubmissionService, request: SteerRequest): Promise<SteerResponse> {
  try {
    await service.steer(request.resourceId, {
      scope: { conversation_id: request.conversationId, turn_id: request.turnId },
      input_id: request.inputId,
      text: request.text,
      user_input: request.userInput,
      skill_instructions: [],
    });
  } catch (cause) {
    throw SteerError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    turnId: request.turnId,
    inputId: request.inputId,
  };
}
export const agentSteerWorkspaceTurn = steer;
