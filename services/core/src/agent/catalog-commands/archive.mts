// Original catalog_commands/archive.rs, c54f796: archive/restore carry exact required watermark shape.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { validateArchive, type ArchiveConversation } from '@research-assistant/agent-core/conversation';
import type { SqliteConversationCatalog } from '../repository/catalog.mts';
import { CatalogCommandError } from '../catalog-commands.mts';
import { CatalogMutationCommandError as ArchiveCommandError, CatalogMutationProofDto as ArchiveProofDto, CatalogMutationStatusResponse as ArchiveStatusResponse } from './mutation.mts';

export { ArchiveCommandError, ArchiveProofDto, ArchiveStatusResponse };
const FAMILY = 'agent.conversation.archive';

export class ArchiveRequest {
  constructor(readonly operationId: string, readonly id: string, readonly archived: boolean, readonly expectedWatermark: bigint | null) { }
  decode(): ArchiveConversation {
    const command = {
      operation_id: this.operationId,
      id: this.id,
      archived: this.archived,
      expected_watermark: this.expectedWatermark,
    };
    try {
      validateArchive(command);
    } catch (cause) {
      throw new ArchiveCommandError('Domain', CatalogCommandError.from(cause));
    }
    return command;
  }
}
export const ArchiveRequestSerde = defineSerde<ArchiveRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      operationId: { shape: { kind: 'uuid' } },
      id: { shape: { kind: 'uuid' } },
      archived: { shape: { kind: 'bool' } },
      expectedWatermark: { shape: { kind: 'option', item: { kind: 'u64' } }, required: true },
    },
  },
  decode(value) {
    const v = value as ArchiveRequest;
    return new ArchiveRequest(v.operationId, v.id, v.archived, v.expectedWatermark);
  },
  encode(value) {
    return value;
  },
});

export async function executeArchive(catalog: SqliteConversationCatalog, request: ArchiveRequest): Promise<ArchiveProofDto> {
  const command = request.decode();
  let proof;
  try {
    proof = await catalog.setArchived(command);
  } catch (cause) {
    throw ArchiveCommandError.from(cause);
  }
  return ArchiveProofDto.new(proof, FAMILY);
}

export async function executeArchiveStatus(catalog: SqliteConversationCatalog, request: ArchiveRequest): Promise<ArchiveStatusResponse> {
  const command = request.decode();
  let status;
  try {
    status = await catalog.archiveStatus(command);
  } catch (cause) {
    throw ArchiveCommandError.from(cause);
  }
  return ArchiveStatusResponse.new(command.operation_id, command.id, status, FAMILY);
}
