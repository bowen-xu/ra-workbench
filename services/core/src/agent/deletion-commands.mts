// Original core/agent/deletion_commands.rs, c54f796. Admission and physical deletion remain in their existing owners.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { validateConversationDeletionRequest, type CatalogError, type CatalogDataFailure, ConversationDeletionError, type ConversationDeletionRequest, type ConversationDeletionReceipt, type ConversationDeletionStore, type ConversationId } from '@research-assistant/agent-core/conversation';
import type { AgentSessionService } from './service.mts';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { BindingDtoSerde, CatalogCommandError, CatalogMutationCommandError, CatalogMutationStatusResponse, type BindingDto } from './catalog-commands.mts';

export class DeleteRequest {
  constructor(readonly schemaVersion: number, readonly requestId: string, readonly conversationId: string, readonly binding: BindingDto | null, readonly expectedTitle: string, readonly expectedDurableCount: bigint, readonly force = false, readonly expectedEpoch: string | null = null) { }
  decode(): ConversationDeletionRequest {
    if (this.schemaVersion !== 1 || this.expectedEpoch !== null && isNilUuid(this.expectedEpoch)) {
      throw new DeleteError('InvalidInput');
    }
    let binding;
    try {
      binding = this.binding?.decode() ?? null;
    } catch {
      throw new DeleteError('InvalidInput');
    }
    const request: ConversationDeletionRequest = {
      request_id: this.requestId,
      conversation_id: this.conversationId as ConversationId,
      binding,
      expected_title: this.expectedTitle,
      expected_durable_count: this.expectedDurableCount,
      force: this.force,
    };
    try {
      validateConversationDeletionRequest(request);
    } catch {
      throw new DeleteError('InvalidInput');
    }
    return request;
  }
}
export const DeleteRequestSerde = defineSerde<DeleteRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      requestId: { shape: { kind: 'uuid' } },
      conversationId: { shape: { kind: 'uuid' } },
      binding: { shape: { kind: 'option', item: BindingDtoSerde.shape } },
      expectedTitle: { shape: { kind: 'string' } },
      expectedDurableCount: { shape: { kind: 'u64' } },
      force: { shape: { kind: 'bool' }, default: false },
      expectedEpoch: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
    },
  },
  decode(value) {
    const v = value as DeleteRequest;
    return new DeleteRequest(v.schemaVersion, v.requestId, v.conversationId, v.binding, v.expectedTitle, v.expectedDurableCount, v.force, v.expectedEpoch);
  },
  encode(value) {
    return value;
  },
});

export class DeleteResponse {
  readonly schemaVersion = 1;
  constructor(readonly requestId: string, readonly conversationId: string) { }
  static from(receipt: ConversationDeletionReceipt): DeleteResponse {
    return new DeleteResponse(receipt.request_id, receipt.conversation_id);
  }
}
export const DeleteResponseSerde = defineSerde<DeleteResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    requestId: { shape: { kind: 'uuid' } },
    conversationId: { shape: { kind: 'uuid' } },
  },
});
export type DeleteErrorKind = 'InvalidInput' | 'NotFound' | 'Conflict' | 'Busy' | 'TooLarge' | 'Corrupt' | 'Unavailable' | 'NotArchived' | 'BranchHistory' | 'ProposalApplications' | 'ExecutionWorkspace' | 'Data';

export class DeleteError extends Error {
  constructor(readonly kind: DeleteErrorKind, readonly original?: CatalogDataFailure) {
    super(original?.message ?? kind);
    this.name = 'DeleteError';
  }
  static from(error: unknown): DeleteError {
    if (!(error instanceof ConversationDeletionError))
      throw error;
    switch (error.kind) {
      case 'Data': return new DeleteError('Data', error.cause as CatalogDataFailure);
      case 'Catalog': return new DeleteError((error.cause as CatalogError).code);
      case 'NotArchived': return new DeleteError('NotArchived');
      case 'Retained': return new DeleteError(({
        branchHistory: 'BranchHistory',
        proposalApplications: 'ProposalApplications',
        executionWorkspace: 'ExecutionWorkspace',
      } as const)[error.retention!]);
    }
  }
  toJSON(): JsonValue {
    return this.kind === 'Data' ? new CatalogMutationCommandError('Data', this.original!).toJSON() : this.kind[0]!.toLowerCase() + this.kind.slice(1);
  }
}
export const DeleteErrorSerde = defineSerde<DeleteError>({
  kind: 'custom',
  read() {
    throw new Error('delete error is serialize-only');
  },
  write(value) {
    return (value as DeleteError).toJSON();
  },
});
export type BatchDeleteItem = {
  status: 'deleted';
  requestId: string;
  conversationId: string;
  cleanupPending: boolean;
} | {
  status: 'failed';
  requestId: string;
  conversationId: string;
  error: DeleteError;
};
export const BatchDeleteItemSerde = defineSerde<BatchDeleteItem>({
  kind: 'enum',
  tag: 'status',
  variants: [
    {
      name: 'deleted',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          requestId: { shape: { kind: 'uuid' } },
          conversationId: { shape: { kind: 'uuid' } },
          cleanupPending: { shape: { kind: 'bool' } },
        },
      },
    },
    {
      name: 'failed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          requestId: { shape: { kind: 'uuid' } },
          conversationId: { shape: { kind: 'uuid' } },
          error: { shape: DeleteErrorSerde.shape },
        },
      },
    },
  ],
});

export interface BatchDeleteResponse {
  schemaVersion: number;
  results: readonly BatchDeleteItem[];
}
export const BatchDeleteResponseSerde = defineSerde<BatchDeleteResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    results: { shape: { kind: 'array', item: BatchDeleteItemSerde.shape } },
  },
});

export async function executeBatch(service: AgentSessionService, catalog: SqliteConversationCatalog, inputs: readonly DeleteRequest[]): Promise<BatchDeleteResponse> {
  if (inputs.some(request => request.expectedEpoch !== null)) {
    throw new DeleteError('InvalidInput');
  }
  const requests = inputs.map(request => request.decode());
  const identities = requests.map(request => [request.request_id, request.conversation_id] as const);
  let results;
  try {
    results = await service.deleteConversationsBatch(catalog, requests);
  } catch (cause) {
    throw DeleteError.from(cause);
  }
  // Preserve Rust zip: no identities invented for a missing result.
  return {
    schemaVersion: 1,
    results: identities.slice(0, results.length).map(([requestId, conversationId], index) => {
      const result = results[index]!;
      return result.ok ? {
        status: 'deleted',
        requestId,
        conversationId,
        cleanupPending: result.cleanupPending,
      } : {
        status: 'failed',
        requestId,
        conversationId,
        error: DeleteError.from(result.error),
      };
    }),
  };
}

export async function execute(service: AgentSessionService, catalog: SqliteConversationCatalog, input: DeleteRequest): Promise<DeleteResponse> {
  const epoch = input.expectedEpoch, request = input.decode();
  let receipt;
  try {
    if (epoch !== null) {
      await catalog.checkDeletionEpoch(request.request_id, epoch);
      receipt = await service.deleteConversationInEpoch(catalog, request, epoch);
    } else {
      receipt = await service.deleteConversation(catalog, request);
    }
  } catch (cause) {
    throw DeleteError.from(cause);
  }
  return DeleteResponse.from(receipt);
}

export async function executeStatus(catalog: ConversationDeletionStore, input: DeleteRequest): Promise<CatalogMutationStatusResponse> {
  let request;
  try {
    request = input.decode();
  } catch {
    throw new CatalogMutationCommandError('Domain', new CatalogCommandError('InvalidInput'));
  }
  let status;
  try {
    status = await catalog.deletionStatus(request);
  } catch (cause) {
    throw CatalogMutationCommandError.from(cause);
  }
  return CatalogMutationStatusResponse.new(request.request_id, request.conversation_id, status, 'agent.conversation.delete');
}
export const agentDeleteConversationsBatch = executeBatch;
export const agentDeleteConversation = execute;
export const agentReadConversationDeletionStatus = executeStatus;
