// Original conversation/deletion.rs at Workbench c54f796.
import type { ConversationBinding, ConversationId, CatalogMutationStatus } from './index.mts';
import { CatalogDataFailure, CatalogError, CatalogMutationError } from './catalog.mts';
import { isNilUuid, rustTrim } from '../primitives.mts';

export interface ConversationDeletionRequest {
  readonly request_id: string;
  readonly conversation_id: ConversationId;
  readonly binding: ConversationBinding | null;
  readonly expected_title: string;
  readonly expected_durable_count: bigint;
  readonly force: boolean;
}

export function validateConversationDeletionRequest(request: ConversationDeletionRequest): void {
  const binding = request.binding;
  if (isNilUuid(request.request_id) || isNilUuid(request.conversation_id) || rustTrim(request.expected_title) === '' || [...request.expected_title].length > 180 || request.expected_title.includes('\0') || request.expected_durable_count > 9007199254740991n || binding !== null && (rustTrim(binding.resourceId) === '' || [...binding.resourceId].length > 256 || binding.resourceId.includes('\0'))) {
    throw new CatalogError('InvalidInput');
  }
}

export interface ConversationDeletionReceipt {
  readonly request_id: string;
  readonly conversation_id: ConversationId;
}
export type ConversationRetention = 'branchHistory' | 'proposalApplications' | 'executionWorkspace';

export class ConversationDeletionError extends Error {
  readonly kind: 'Catalog' | 'Data' | 'NotArchived' | 'Retained';
  readonly retention: ConversationRetention | undefined;
  constructor(reason: CatalogError | CatalogDataFailure | 'NotArchived' | ConversationRetention) {
    const retention = typeof reason === 'string' && reason !== 'NotArchived' ? reason : undefined;
    const display = {
      branchHistory: 'BranchHistory',
      proposalApplications: 'ProposalApplications',
      executionWorkspace: 'ExecutionWorkspace',
    };
    super(reason instanceof Error ? reason.message : reason === 'NotArchived' ? 'only archived conversations may be physically deleted' : 'conversation history is retained by ' + display[reason], reason instanceof Error ? { cause: reason } : undefined);
    this.name = 'ConversationDeletionError';
    this.kind = reason instanceof CatalogError ? 'Catalog' : reason instanceof CatalogDataFailure ? 'Data' : reason === 'NotArchived' ? 'NotArchived' : 'Retained';
    this.retention = retention;
  }
}
export type ConversationDeletionFuture = Promise<ConversationDeletionReceipt>;
export abstract class ConversationDeletionStore {
  abstract delete(request: ConversationDeletionRequest): ConversationDeletionFuture;
  async deleteInEpoch(_request: ConversationDeletionRequest, _expectedEpoch: string): ConversationDeletionFuture {
    throw new ConversationDeletionError(new CatalogError('Unavailable'));
  }
  async deletionStatus(_request: ConversationDeletionRequest): Promise<CatalogMutationStatus> {
    throw new CatalogMutationError(new CatalogError('Unavailable'));
  }
}
