// Original agent/subtask_commands.rs, c54f796. Read-only scheduling projection; conversation history remains authoritative.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../storage/connection.mts';
import type { AppStore } from '../storage/index.mts';
import * as tasks from './repository/subtasks.mts';

export interface ChildTaskSummary {
  schemaVersion: number;
  childConversationId: string;
  parentConversationId: string;
  parentContextSnapshotId: string;
  childContextSnapshotId: string;
  depth: number;
  modelCalls: number;
  toolCalls: number;
  status: string;
  createdAt: string;
  finishedAt: string | null;
}
const uuid = { kind: 'uuid' } as const;
const number = { kind: 'u32' } as const;
const text = { kind: 'string' } as const;
export const ChildTaskSummarySerde = defineSerde<ChildTaskSummary>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: number },
    childConversationId: { shape: uuid },
    parentConversationId: { shape: uuid },
    parentContextSnapshotId: { shape: uuid },
    childContextSnapshotId: { shape: uuid },
    depth: { shape: number },
    modelCalls: { shape: number },
    toolCalls: { shape: number },
    status: { shape: text },
    createdAt: { shape: text },
    finishedAt: { shape: { kind: 'option', item: text } },
  },
});

export class Error extends globalThis.Error {
  constructor(readonly kind: 'InvalidInput' | 'Conflict' | 'StorageUnavailable' | 'Corrupt') {
    super(kind);
    this.name = 'SubtaskCommandError';
  }
  toJSON() {
    return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('subtask command error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});

export function status(value: tasks.Status): string {
  switch (value) {
    case 'running': return 'running';
    case 'completed': return 'completed';
    case 'canceled': return 'canceled';
    case 'failed': return 'failed';
    case 'recovery_required': return 'recovery_required';
  }
}

function project(record: tasks.Record): ChildTaskSummary {
  return {
    schemaVersion: 1,
    childConversationId: record.child_conversation_id,
    parentConversationId: record.parent_conversation_id,
    parentContextSnapshotId: record.parent_context_snapshot_id,
    childContextSnapshotId: record.child_context_snapshot_id,
    depth: record.depth,
    modelCalls: record.model_calls,
    toolCalls: record.tool_calls,
    status: status(record.status),
    createdAt: record.created_at,
    finishedAt: record.finished_at,
  };
}

function failure(error: unknown): Error {
  if (!(error instanceof tasks.SubtaskStorageError))
    throw error;
  return new Error(error.code === 'Storage' ? 'StorageUnavailable' : 'Corrupt');
}

export async function listIn(db: Connection, parentConversationId: string, requestedLimit: number | null = null): Promise<ChildTaskSummary[]> {
  const limit = requestedLimit ?? 64;
  if (isNilUuid(parentConversationId) || limit === 0 || limit > 128) {
    throw new Error('InvalidInput');
  }
  let records;
  try {
    records = await tasks.listForParent(db, parentConversationId, limit);
  } catch (cause) {
    throw failure(cause);
  }
  return records.map(project);
}

export async function list(store: AppStore, parentConversationId: string, requestedLimit: number | null): Promise<ChildTaskSummary[]> {
  const limit = requestedLimit ?? 64;
  if (isNilUuid(parentConversationId) || limit === 0 || limit > 128) {
    throw new Error('InvalidInput');
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('StorageUnavailable');
  }
  try {
    return await listIn(guard.raw, parentConversationId, limit);
  } finally {
    await guard.close();
  }
}

export async function reconcile(store: AppStore, parentConversationId: string, childConversationId: string): Promise<ChildTaskSummary> {
  if (isNilUuid(parentConversationId) || isNilUuid(childConversationId)) {
    throw new Error('InvalidInput');
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('StorageUnavailable');
  }
  let changed: boolean;
  let updated: {
    ok: true;
    value: tasks.Record | null;
  } | {
    ok: false;
    error: Error;
  };
  try {
    let record;
    try {
      record = await tasks.findByChild(guard.raw, childConversationId);
    } catch (cause) {
      throw failure(cause);
    }
    if (record === null || record.parent_conversation_id !== parentConversationId) {
      throw new Error('Conflict');
    }
    try {
      changed = await tasks.reconcileTerminal(guard.raw, childConversationId);
    } catch (cause) {
      throw failure(cause);
    }
    try {
      updated = { ok: true, value: await tasks.findByChild(guard.raw, childConversationId) };
    } catch (cause) {
      updated = { ok: false, error: failure(cause) };
    }
  } finally {
    await guard.close();
  }
  if (changed)
    store.notifyAgentSubtasksChanged(parentConversationId);
  if (!updated.ok)
    throw updated.error;
  if (updated.value === null)
    throw new Error('Conflict');
  return project(updated.value);
}
export const agentListChildTasks = list;
export const agentReconcileChildTask = reconcile;
