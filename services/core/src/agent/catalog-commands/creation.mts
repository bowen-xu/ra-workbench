// Original catalog_commands/creation.rs, c54f796: one proof-only creation boundary for native/preview.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { validateCreateBound, type CreateBoundConversation } from '@research-assistant/agent-core/conversation';
import type { SqliteConversationCatalog } from '../repository/catalog.mts';
import { BindingDtoSerde, CatalogCommandError, type BindingDto } from '../catalog-commands.mts';
import { CatalogMutationCommandError as CreateBoundCommandError, CatalogMutationProofDto as CreateBoundProofDto, CatalogMutationStatusResponse as CreateBoundStatusResponse } from './mutation.mts';

export { CreateBoundCommandError, CreateBoundProofDto, CreateBoundStatusResponse };
const FAMILY = 'agent.conversation.create_bound';

export class CreateBoundRequest {
  constructor(readonly operationId: string, readonly id: string, readonly binding: BindingDto) { }
  decode(): CreateBoundConversation {
    let binding;
    try {
      binding = this.binding.decode();
    } catch (cause) {
      if (!(cause instanceof CatalogCommandError))
        throw cause;
      throw new CreateBoundCommandError('Domain', cause);
    }
    const command = {
      operation_id: this.operationId,
      id: this.id,
      binding,
    };
    try {
      validateCreateBound(command);
    } catch (cause) {
      throw new CreateBoundCommandError('Domain', CatalogCommandError.from(cause));
    }
    return command;
  }
}
export const CreateBoundRequestSerde = defineSerde<CreateBoundRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      operationId: { shape: { kind: 'uuid' } },
      id: { shape: { kind: 'uuid' } },
      binding: { shape: { kind: 'ref', resolve: () => BindingDtoSerde.shape } },
    },
  },
  decode(value) {
    const v = value as CreateBoundRequest;
    return new CreateBoundRequest(v.operationId, v.id, v.binding);
  },
  encode(value) {
    return value;
  },
});

export async function executeCreateBound(catalog: SqliteConversationCatalog, request: CreateBoundRequest): Promise<CreateBoundProofDto> {
  const command = request.decode();
  let proof;
  try {
    proof = await catalog.createBound(command);
  } catch (cause) {
    throw CreateBoundCommandError.from(cause);
  }
  return CreateBoundProofDto.new(proof, FAMILY);
}

export async function executeCreateBoundStatus(catalog: SqliteConversationCatalog, request: CreateBoundRequest): Promise<CreateBoundStatusResponse> {
  const command = request.decode();
  let status;
  try {
    status = await catalog.createBoundStatus(command);
  } catch (cause) {
    throw CreateBoundCommandError.from(cause);
  }
  return CreateBoundStatusResponse.new(command.operation_id, command.id, status, FAMILY);
}
