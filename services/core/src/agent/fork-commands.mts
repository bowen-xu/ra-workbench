// Original core/agent/fork_commands.rs, c54f796. Historical branching never starts a model owner.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { ConversationFork, ConversationForkRequest, ConversationForkStore, ConversationId } from '@research-assistant/agent-core/conversation';
import { BindingDto, BindingDtoSerde, SummaryDto, SummaryDtoSerde, CatalogCommandError, CatalogMutationCommandError, CatalogMutationStatusResponse } from './catalog-commands.mts';

export { CatalogMutationCommandError as ForkCommandError, CatalogMutationStatusResponse as ForkStatusResponse } from './catalog-commands.mts';

export class ForkRequest {
  constructor(readonly childId: string, readonly parentId: string, readonly throughTurnId: string, readonly binding: BindingDto, readonly expectedEpoch: string | null = null) { }
  decode(): ConversationForkRequest {
    if (isNilUuid(this.childId) || isNilUuid(this.parentId) || isNilUuid(this.throughTurnId) || this.childId === this.parentId || this.expectedEpoch !== null && isNilUuid(this.expectedEpoch)) {
      throw new CatalogCommandError('InvalidInput');
    }
    return {
      child_id: this.childId as ConversationId,
      parent_id: this.parentId as ConversationId,
      through_turn_id: this.throughTurnId,
      binding: this.binding.decode(),
    };
  }
}
export const ForkRequestSerde = defineSerde<ForkRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      childId: { shape: { kind: 'uuid' } },
      parentId: { shape: { kind: 'uuid' } },
      throughTurnId: { shape: { kind: 'uuid' } },
      binding: { shape: BindingDtoSerde.shape },
      expectedEpoch: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
    },
  },
  decode(value) {
    const v = value as ForkRequest;
    return new ForkRequest(v.childId, v.parentId, v.throughTurnId, v.binding, v.expectedEpoch);
  },
  encode(value) {
    return value;
  },
});

export class ForkResponse {
  readonly schemaVersion = 1;
  constructor(readonly conversation: SummaryDto, readonly parentId: string, readonly throughTurnId: string, readonly parentEndSeq: bigint) { }
  static tryFrom(value: ConversationFork): ForkResponse {
    if (isNilUuid(value.conversation.id) || isNilUuid(value.parent_id) || isNilUuid(value.through_turn_id) || value.conversation.id === value.parent_id || value.parent_end_seq === 0n || value.parent_end_seq > value.conversation.durable_count) {
      throw new CatalogCommandError('Corrupt');
    }
    return new ForkResponse(SummaryDto.tryFrom(value.conversation), value.parent_id, value.through_turn_id, value.parent_end_seq);
  }
}
export const ForkResponseSerde = defineSerde<ForkResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversation: { shape: SummaryDtoSerde.shape },
    parentId: { shape: { kind: 'uuid' } },
    throughTurnId: { shape: { kind: 'uuid' } },
    parentEndSeq: { shape: { kind: 'u64' } },
  },
});

export async function execute(catalog: ConversationForkStore, input: ForkRequest): Promise<ForkResponse> {
  const epoch = input.expectedEpoch;
  let request;
  try {
    request = input.decode();
  } catch (cause) {
    if (!(cause instanceof CatalogCommandError))
      throw cause;
    throw new CatalogMutationCommandError('Domain', cause);
  }
  let result;
  try {
    result = epoch === null ? await catalog.fork(request) : await catalog.forkInEpoch(request, epoch);
  } catch (cause) {
    throw CatalogMutationCommandError.from(cause);
  }
  if (result.conversation.id !== request.child_id || result.parent_id !== request.parent_id || result.through_turn_id !== request.through_turn_id) {
    throw new CatalogMutationCommandError('Domain', new CatalogCommandError('Corrupt'));
  }
  try {
    return ForkResponse.tryFrom(result);
  } catch (cause) {
    if (!(cause instanceof CatalogCommandError))
      throw cause;
    throw new CatalogMutationCommandError('Domain', cause);
  }
}

export async function executeStatus(catalog: ConversationForkStore, input: ForkRequest): Promise<CatalogMutationStatusResponse> {
  let request;
  try {
    request = input.decode();
  } catch (cause) {
    if (!(cause instanceof CatalogCommandError))
      throw cause;
    throw new CatalogMutationCommandError('Domain', cause);
  }
  let status;
  try {
    status = await catalog.forkStatus(request);
  } catch (cause) {
    throw CatalogMutationCommandError.from(cause);
  }
  return CatalogMutationStatusResponse.new(request.child_id, request.child_id, status, 'agent.conversation.fork');
}
export const agentForkConversation = execute;
export const agentReadConversationForkStatus = executeStatus;
