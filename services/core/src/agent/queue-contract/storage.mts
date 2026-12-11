// Original queue_contract/storage.rs, c54f796: finite safe diagnostics without queued payloads.
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { QueueEditIntent, QueueEditScope } from '../../data-interface/sql-immediate/queue-edit/types.mts';
import { QueueEditFailure } from '../../data-interface/sql-immediate/queue-edit/types.mts';
import { SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import { QueueStorageError as RepositoryQueueStorageError } from '../repository/input-queue/error.mts';
import { CommandError } from '../queue-contract.mts';

export class QueueStorageError {
  constructor(readonly conversationId: string, readonly requestId: string, readonly operationId: string, readonly scope: QueueEditScope, readonly reason: SqlImmediateFailure) { }
  toJSON(): JsonValue {
    return {
      conversationId: this.conversationId,
      requestId: this.requestId,
      operationId: this.operationId,
      scope: this.scope,
      reason: this.reason.toJSON(),
    };
  }
}

export function failure(intent: QueueEditIntent, cause: unknown): CommandError {
  if (!(cause instanceof QueueEditFailure))
    throw cause;
  if (cause.kind === 'Domain') {
    if (!(cause.original instanceof RepositoryQueueStorageError)) {
      throw cause.original;
    }
    return CommandError.from(cause.original);
  }
  if (!(cause.original instanceof SqlImmediateFailure))
    throw cause.original;
  return new CommandError('Storage', new QueueStorageError(intent.conversationId, intent.requestId, intent.requestId, intent.scope, cause.original));
}
