// Original core/agent/fork_origin_commands.rs, c54f796. Provenance remains bound to the original host.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { ConversationForkOrigin, ConversationForkReader, ConversationId } from '@research-assistant/agent-core/conversation';
import { BindingDtoSerde, SummaryDtoSerde, CatalogCommandError, SummaryDto, type BindingDto } from './catalog-commands.mts';

export interface OriginRequest {
  conversationId: string;
  binding: BindingDto;
}
export const OriginRequestSerde = defineSerde<OriginRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    binding: { shape: BindingDtoSerde.shape },
  },
});

export class OriginDto {
  constructor(readonly parent: SummaryDto, readonly throughTurnId: string, readonly parentEndSeq: bigint) { }
  static tryFrom(value: ConversationForkOrigin): OriginDto {
    if (isNilUuid(value.parent.id) || isNilUuid(value.through_turn_id) || value.parent_end_seq === 0n || value.parent_end_seq > value.parent.durable_count) {
      throw new CatalogCommandError('Corrupt');
    }
    return new OriginDto(SummaryDto.tryFrom(value.parent), value.through_turn_id, value.parent_end_seq);
  }
}
export const OriginDtoSerde = defineSerde<OriginDto>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    parent: { shape: SummaryDtoSerde.shape },
    throughTurnId: { shape: { kind: 'uuid' } },
    parentEndSeq: { shape: { kind: 'u64' } },
  },
});

export interface OriginResponse {
  schemaVersion: number;
  conversationId: string;
  origin: OriginDto | null;
}
export const OriginResponseSerde = defineSerde<OriginResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    origin: { shape: { kind: 'option', item: OriginDtoSerde.shape } },
  },
});

export async function execute(reader: ConversationForkReader, request: OriginRequest): Promise<OriginResponse> {
  if (isNilUuid(request.conversationId)) {
    throw new CatalogCommandError('InvalidInput');
  }
  const child = request.conversationId as ConversationId;
  const binding = request.binding.decode();
  let origin;
  try {
    origin = await reader.readOrigin(child, binding);
  } catch (cause) {
    throw CatalogCommandError.from(cause);
  }
  if (origin?.parent.id === child)
    throw new CatalogCommandError('Corrupt');
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    origin: origin === null ? null : OriginDto.tryFrom(origin),
  };
}
export const agentReadConversationForkOrigin = execute;
