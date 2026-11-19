// Original queue_contract/storage.rs, c54f796: finite safe diagnostics without queued payloads.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {QueueEditIntent, QueueEditScope} from '../../data-interface/sql-immediate/queue-edit/types.mts';
import {QueueEditFailure} from '../../data-interface/sql-immediate/queue-edit/types.mts';
import type {SqlImmediateFailure} from '../../data-interface/sql-immediate/types.mts';
import {CommandError} from '../queue-contract.mts';
export class QueueStorageError {
  constructor(readonly conversationId: string, readonly requestId: string, readonly operationId: string, readonly scope: QueueEditScope, readonly reason: SqlImmediateFailure) {}
  toJSON(): JsonValue {return {conversationId: this.conversationId, requestId: this.requestId, operationId: this.operationId, scope: this.scope, reason: this.reason.toJSON()};}
}
export function failure(intent: QueueEditIntent, cause: QueueEditFailure): CommandError {return cause.kind === 'Domain' ? CommandError.from(cause.original) : new CommandError('Storage', new QueueStorageError(intent.conversationId, intent.requestId, intent.requestId, intent.scope, cause.original));}
