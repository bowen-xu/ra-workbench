// Original queue_contract/operation.rs, c54f796: existing SQL owner and retained worker transport.
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import { QueueEditFailure, type QueueEditIntent } from '../../data-interface/sql-immediate/queue-edit/types.mts';
import type { QueueScopeTargetObservation } from '../../data-interface/sql-immediate/queue-edit/authorization.mts';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import type { AppStore } from '../../storage/index.mts';
import { WorkerRetention } from '../repository/catalog/worker-retention.mts';
import { failure } from './storage.mts';
import { editStatus, type EditStatusResponse } from './status.mts';

export function workerFailure(intent: QueueEditIntent): QueueEditFailure {
  return new QueueEditFailure('Storage', new SqlImmediateFailure('Unknown', SqlImmediateDiagnostic.forOperation(intent.requestId, undefined, 'queue-edit-worker', 'queue_edit_worker_failed')));
}

async function retained<T>(intent: QueueEditIntent, retention: WorkerRetention, operation: () => Promise<T>): Promise<T> {
  let result: {
    ok: true;
    value: T;
  } | {
    ok: false;
    error: unknown;
  };
  try {
    result = await retention.spawn(async () => {
      try {
        return { ok: true as const, value: await operation() };
      } catch (error) {
        return { ok: false as const, error };
      }
    });
  } catch {
    throw failure(intent, workerFailure(intent));
  }
  if (!result.ok)
    throw result.error;
  return result.value;
}

export async function executeEdit(store: AppStore, intent: QueueEditIntent, retention: WorkerRetention, observedTarget?: QueueScopeTargetObservation): Promise<InputQueue> {
  const database = store.sharedAgentConnection();
  return retained(intent, retention, async () => {
    try {
      return (await database.editInputQueue(intent, observedTarget)).queue;
    } catch (cause) {
      throw failure(intent, cause);
    }
  });
}

export async function readEditStatus(store: AppStore, intent: QueueEditIntent, retention: WorkerRetention): Promise<EditStatusResponse> {
  const database = store.sharedAgentConnection();
  return retained(intent, retention, async () => {
    let status;
    try {
      status = await database.inputQueueEditStatus(intent);
    } catch (cause) {
      throw failure(intent, cause);
    }
    return editStatus(intent, status);
  });
}
