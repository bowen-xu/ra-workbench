// Original catalog_commands/rename.rs, c54f796: proof-only rename and independent read-only status.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { validateRename, type RenameConversation } from '@research-assistant/agent-core/conversation';
import type { SqliteConversationCatalog } from '../repository/catalog.mts';
import { CatalogCommandError } from '../catalog-commands.mts';
import { CatalogMutationCommandError as RenameCommandError, CatalogMutationProofDto as RenameProofDto, CatalogMutationStatusResponse as RenameStatusResponse } from './mutation.mts';

export { RenameCommandError, RenameProofDto, RenameStatusResponse };
const FAMILY = 'agent.conversation.rename';

export class RenameRequest {
  constructor(readonly operationId: string, readonly id: string, readonly expectedTitle: string, readonly title: string) { }
  decode(): RenameConversation {
    const command = {
      operation_id: this.operationId,
      id: this.id,
      expected_title: this.expectedTitle,
      title: this.title,
    };
    try {
      validateRename(command);
    } catch (cause) {
      throw new RenameCommandError('Domain', CatalogCommandError.from(cause));
    }
    return command;
  }
}
export const RenameRequestSerde = defineSerde<RenameRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      operationId: { shape: { kind: 'uuid' } },
      id: { shape: { kind: 'uuid' } },
      expectedTitle: { shape: { kind: 'string' } },
      title: { shape: { kind: 'string' } },
    },
  },
  decode(value) {
    const v = value as RenameRequest;
    return new RenameRequest(v.operationId, v.id, v.expectedTitle, v.title);
  },
  encode(value) {
    return value;
  },
});

export async function executeRename(catalog: SqliteConversationCatalog, request: RenameRequest): Promise<RenameProofDto> {
  const command = request.decode();
  let proof;
  try {
    proof = await catalog.rename(command);
  } catch (cause) {
    throw RenameCommandError.from(cause);
  }
  return RenameProofDto.new(proof, FAMILY);
}

export async function executeRenameStatus(catalog: SqliteConversationCatalog, request: RenameRequest): Promise<RenameStatusResponse> {
  const command = request.decode();
  let status;
  try {
    status = await catalog.renameStatus(command);
  } catch (cause) {
    throw RenameCommandError.from(cause);
  }
  return RenameStatusResponse.new(command.operation_id, command.id, status, FAMILY);
}
