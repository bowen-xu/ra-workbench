// Original workspace_submission/input_queue.rs: scope checks stay inside the shared transaction.
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../workspace-submission.mts';
import { confirmScope, unbound, type ConfirmedScope } from './scope.mts';
import { QueueStorageError } from '../repository/input-queue/error.mts';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import * as inputQueue from '../repository/input-queue.mts';
import { QueueError } from '@research-assistant/agent-core/input-queue';
import type { Connection } from '../../storage/connection.mts';
import { intoQueue, QueueEditFailure, type QueueEditIntent } from '../../data-interface/sql-immediate/queue-edit/types.mts';
import { workerFailure } from '../queue-contract.mts';

export async function readInputQueue(self: WorkspaceSubmissionService, workspaceResource: string, conversation: string) {
  const store = self.store.clone();
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(async () => {
      // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
      let scope: ConfirmedScope;
      try {
        scope = await confirmScope(self, conversation, workspaceResource);
      } catch (cause) {
        throw new inputQueue.Error(unbound(cause) ? 'Closed' : 'Storage');
      }
      const db = await store.connection().catch(() => {
        throw new inputQueue.Error('Storage');
      });
      try {
        return await inputQueue.readChecked(db.raw, conversation, db => binding(db, scope));
      } finally {
        await db.close();
      }
    });
  } catch (cause) {
    if (cause instanceof inputQueue.Error)
      throw cause;
    throw new inputQueue.Error('Storage');
  }
}

export async function editInputQueueIntent(self: WorkspaceSubmissionService, intent: QueueEditIntent) {
  intent = intent.clone();
  if (['prepare', 'release', 'admitted'].includes(intent.edit.kind) || intent.scope.kind !== 'workspace') {
    throw new QueueEditFailure('Domain', inputQueue.Error.fromQueue(new QueueError('Invalid')));
  }
  const database = self.store.sharedAgentConnection();
  try {
    await using retention = self.workerRetention();
    return intoQueue(await retention.spawn(async () => {
      // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
      // A scope the package does not confirm is the refusal the transaction gave; a check that cannot be made writes nothing.
      try {
        await confirmScope(self, intent.conversationId, intent.resource());
      } catch (cause) {
        throw unbound(cause) ? new QueueEditFailure('Domain', new QueueStorageError('Closed')) : new QueueEditFailure('Storage', new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(intent.requestId, undefined, 'queue-edit-authorize', 'queue_edit_storage_unavailable')));
      }
      return database.editInputQueue(intent);
    }));
  } catch (cause) {
    if (cause instanceof QueueEditFailure)
      throw cause;
    throw workerFailure(intent);
  }
}

export async function readInputQueueEditStatus(self: WorkspaceSubmissionService, intent: QueueEditIntent) {
  intent = intent.clone();
  const database = self.store.sharedAgentConnection();
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(() => database.inputQueueEditStatus(intent));
  } catch (cause) {
    if (cause instanceof QueueEditFailure)
      throw cause;
    throw workerFailure(intent);
  }
}

async function binding(db: Connection, scope: ConfirmedScope) {
  try {
    await scope.checkBinding(db);
  } catch (cause) {
    throw new inputQueue.Error(cause instanceof WorkspaceSubmissionError && cause.kind === 'Unbound' ? 'Closed' : 'Storage');
  }
}
