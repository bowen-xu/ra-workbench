// Original catalog/mutation.rs, c54f796: preserve safe receipt, phase, code and operation identity.
import { CatalogError, CatalogDataFailure, CatalogMutationError, type CatalogMutationProof, type CatalogMutationStatus, type ConversationId } from '@research-assistant/agent-core/conversation';
import { SqlImmediateFailure, type SqlImmediateReceipt, type SqlImmediateStatus } from '../../../data-interface/sql-immediate/types.mts';

export function validateMutation(validate: () => void): void {
  try {
    validate();
  } catch (cause) {
    if (cause instanceof CatalogError)
      throw new CatalogMutationError(cause);
    throw cause;
  }
}

export function proof(id: ConversationId, receipt: SqlImmediateReceipt): CatalogMutationProof {
  return {
    operation_id: receipt.operationId,
    conversation_id: id,
    epoch: receipt.epoch,
    sql_fence: receipt.sqlFence.position,
    replayed: receipt.replayed,
  };
}

export function workerFailure(operation_id: string, writing: boolean, phase: string, safe_cause: string): CatalogMutationError {
  return new CatalogMutationError(new CatalogDataFailure(writing ? 'Unknown' : 'Unavailable', {
    operationId: operation_id,
    epoch: null,
    sqlFence: null,
    phase,
    sqliteCode: null,
    sqliteExtendedCode: null,
    safeCause: safe_cause,
  }));
}

export function mutationError(error: unknown): CatalogMutationError {
  if (!(error instanceof SqlImmediateFailure))
    throw error;
  if (error.kind === 'Domain') {
    return new CatalogMutationError(error.reason as CatalogError);
  }
  const d = error.diagnostic();
  if (d === undefined)
    throw new Error('missing SQL failure diagnostic');
  return new CatalogMutationError(new CatalogDataFailure(error.kind, {
    operationId: d.operationId,
    epoch: d.epoch,
    sqlFence: d.sqlFence,
    phase: d.phase,
    sqliteCode: d.sqliteCode,
    sqliteExtendedCode: d.sqliteExtendedCode,
    safeCause: d.safeCause,
  }));
}

export function status(id: ConversationId, value: SqlImmediateStatus): CatalogMutationStatus {
  if (value.kind === 'committed') {
    return { kind: 'committed', proof: proof(id, value.receipt) };
  }
  if (value.kind === 'noSqlReceipt') {
    return {
      kind: 'noSqlReceipt',
      epoch: value.epoch,
      sql_fence: value.sqlFence.position,
      closed: value.closed,
    };
  }
  return {
    kind: 'unconfirmed',
    epoch: value.epoch,
    sql_fence: value.sqlFence.position,
    blocked: value.blocked,
    closed: value.closed,
    reason: value.reason,
  };
}

export async function runWorker<T>(owner: import('../catalog.mts').SqliteConversationCatalog, operation: string, writing: boolean, phase: string, cause: string, body: () => Promise<T>): Promise<T> {
  try {
    return await owner.workerRetention.spawn(body);
  } catch (error) {
    if (error instanceof SqlImmediateFailure)
      throw mutationError(error);
    throw workerFailure(operation, writing, phase, cause);
  }
}
