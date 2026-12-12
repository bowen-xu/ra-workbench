// Original agent/child_creation.rs, c54f796: preserve one complete creation identity through uncertainty.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ConversationBindingSerde, type ConversationBinding, type ConversationCatalog, type CreateBoundConversation, type CreateBoundProof } from '@research-assistant/agent-core/conversation';
import { uuidV5 } from '../data-interface/operation-identity.mts';
import { CreateBoundCommandError } from './catalog-commands.mts';

export * as status from './child-creation/status.mts';
export type Host = 'Workspace' | 'Source' | 'Note';
export const Host = {
  Workspace: 'Workspace',
  Source: 'Source',
  Note: 'Note',
} as const;

function toolChildId(turnId: string, callId: string, prefix: string): string {
  return uuidV5(turnId, Buffer.concat([Buffer.from(prefix), Buffer.from(callId)]));
}
export const workspaceToolChildId = (turn: string, call: string): string => toolChildId(turn, call, 'agent.workspace_child.tool_call:v1:');
export const sourceToolChildId = (turn: string, call: string): string => toolChildId(turn, call, 'agent.reading_child.tool_call:v1:');
export const noteToolChildId = (turn: string, call: string): string => toolChildId(turn, call, 'agent.note_child.tool_call:v1:');

export function intent(id: string, binding: ConversationBinding, host: Host): CreateBoundConversation {
  return {
    operation_id: uuidV5(id, Buffer.from(host === 'Workspace' ? 'agent.workspace_child.create_bound:v1' : host === 'Source' ? 'agent.reading_child.create_bound:v1' : 'agent.note_child.create_bound:v1')),
    id,
    binding: structuredClone(binding),
  };
}

export class CreationIntent {
  constructor(readonly operationId: string, readonly id: string, readonly binding: ConversationBinding) { }
  static from(command: CreateBoundConversation): CreationIntent {
    return new CreationIntent(command.operation_id, command.id, structuredClone(command.binding));
  }
}
export const CreationIntentSerde = defineSerde<CreationIntent>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    operationId: { shape: { kind: 'uuid' } },
    id: { shape: { kind: 'uuid' } },
    binding: { shape: ConversationBindingSerde.shape },
  },
});

export class CreationFailure extends Error {
  constructor(readonly creation: CreationIntent, readonly reason: CreateBoundCommandError) {
    super(reason.message);
    this.name = 'ChildCreationFailure';
  }
  toJSON(): Readonly<Record<string, JsonValue>> {
    return {
      creation: decodeJsonValue(CreationIntentSerde.encode(this.creation)),
      reason: this.reason.toJSON(),
    };
  }
}
export const CreationFailureSerde = defineSerde<CreationFailure>({
  kind: 'custom',
  read() {
    throw new Error('child creation failure is serialize-only');
  },
  write(value) {
    return (value as CreationFailure).toJSON();
  },
});

export async function create(catalog: ConversationCatalog, command: CreateBoundConversation): Promise<CreateBoundProof> {
  try {
    return await catalog.createBound(structuredClone(command));
  } catch (cause) {
    throw new CreationFailure(CreationIntent.from(command), CreateBoundCommandError.from(cause));
  }
}
// The original unknown_tool_error helper is individually cfg(test), not a production implementation.
