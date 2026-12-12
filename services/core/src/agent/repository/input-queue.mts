// Original agent/repository/input_queue.rs, c54f796: transactional snapshots and exact retry receipts, no model execution.
import { InputQueue, QueueError, type QueueEdit, type QueuedInput } from '@research-assistant/agent-core/input-queue';
import { ConversationBindingSerde, type ConversationBinding } from '@research-assistant/agent-core/conversation';
import type { UserInput } from '@research-assistant/agent-api';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../storage/connection.mts';
import { SqlRepositoryError } from './sql-error.mts';
import * as editBody from './input-queue/edit.mts';

export { pauseOnStartup } from './input-queue/startup.mts';
export { pauseForTurnChecked } from './input-queue/stop.mts';
export { pauseIn as pauseForHistoryRewriteIn, requireStartableIn } from './input-queue/history-rewrite.mts';
export { admitAndResumeChecked, admitChecked, admitCheckedWithImages, admitInTx } from './input-queue/admission.mts';
export { preparePreviewChecked, preparePreviewIn, prepareResolvedPreviewIn, preparedHeadIn, claimableHeadIn, claimPreviewIn } from './input-queue/preview.mts';
export { type UnstartedQueueAdmission, listUnstartedChecked } from './input-queue/unstarted.mts';
export * as startInspection from './input-queue/start-inspection.mts';
export { readPendingPreviewChecked } from './input-queue/recovery.mts';
export { cancelPreviewChecked, cancelPreviewIn, readCancelPreviewReceipt } from './input-queue/cancel-preview.mts';
export { applyInTxSql, applyHandoffRemovalInTxSql, loadSql, requireOpenSql, readFrozenEditSql, readLegacyEditSql, readEditReceiptSql } from './input-queue/edit.mts';
export type QueueSqlError = SqlRepositoryError<QueueStorageError>;
export const QueueSqlError = SqlRepositoryError;
import { QueueStorageError } from './input-queue/error.mts';

export { QueueStorageError, QueueStorageError as Error } from './input-queue/error.mts';
/** Original decode_prepared_snapshot delegates to the live queue snapshot contract. */
export function decodePreparedSnapshot(json: string, conversation: string): InputQueue {
  return Snapshot.decode(json, conversation);
}

interface SnapshotWire {
  readonly version: number;
  readonly conversation: string;
  readonly revision: bigint;
  readonly paused: boolean;
  readonly inputs: readonly (readonly [string, string])[];
  readonly origins: readonly (readonly [string, ConversationBinding])[];
  readonly user_inputs: readonly (readonly [string, readonly UserInput[]])[];
  readonly paused_inputs: readonly string[];
  readonly preparing: string | null;
}
const SnapshotSerde = defineSerde<SnapshotWire>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    version: { shape: { kind: 'u32' } },
    conversation: { shape: { kind: 'uuid' } },
    revision: { shape: { kind: 'u64' } },
    paused: { shape: { kind: 'bool' } },
    inputs: { shape: {
        kind: 'array',
        item: { kind: 'tuple', items: [{ kind: 'uuid' }, { kind: 'string' }] },
      } },
    origins: {
      shape: {
        kind: 'array',
        item: { kind: 'tuple', items: [{ kind: 'uuid' }, ConversationBindingSerde.shape] },
      },
      default: [],
    },
    user_inputs: {
      shape: {
        kind: 'array',
        item: {
          kind: 'tuple',
          items: [{ kind: 'uuid' }, { kind: 'array', item: UserInputSerde.shape }],
        },
      },
      default: [],
    },
    paused_inputs: { shape: { kind: 'array', item: { kind: 'uuid' } }, default: [] },
    preparing: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});
export const Snapshot = {
  encode(queue: InputQueue): string {
    try {
      const inputs = queue.inputs();
      const value: SnapshotWire = {
        version: inputs.some(input => queue.inputPaused(input.id)) ? 4 : inputs.some(input => input.userInput.length !== 0) ? 3 : 2,
        conversation: queue.conversationId(),
        revision: queue.revision(),
        paused: queue.paused(),
        inputs: inputs.map(input => [input.id, input.text]),
        origins: inputs.flatMap(input => input.origin === null ? [] : [[input.id, input.origin] as const]),
        user_inputs: inputs.filter(input => input.userInput.length !== 0).map(input => [input.id, input.userInput]),
        paused_inputs: inputs.filter(input => queue.inputPaused(input.id)).map(input => input.id),
        preparing: queue.preparing(),
      };
      const wire = writeShape(SnapshotSerde.shape, value) as Record<string, JsonValue>;
      if (value.origins.length === 0)
        delete wire.origins;
      if (value.user_inputs.length === 0)
        delete wire.user_inputs;
      if (value.paused_inputs.length === 0)
        delete wire.paused_inputs;
      return new TextDecoder().decode(encodeJsonValue(wire));
    } catch {
      throw new QueueStorageError('Corrupt');
    }
  },
  decode(json: string, conversation: string): InputQueue {
    try {
      const value = SnapshotSerde.decode(Buffer.from(json));
      if (![1, 2, 3, 4].includes(value.version) || value.conversation !== conversation || value.version === 1 && value.origins.length !== 0 || value.version < 4 && value.paused_inputs.length !== 0) {
        throw new QueueStorageError('Corrupt');
      }
      const userInputs = new Map<string, readonly UserInput[]>();
      const origins = new Map<string, ConversationBinding>();
      for (const [id, input] of value.user_inputs) {
        if (value.version < 3 || !value.inputs.some(([inputId]) => inputId === id) || userInputs.has(id)) {
          throw new QueueStorageError('Corrupt');
        }
        userInputs.set(id, input);
      }
      for (const [id, origin] of value.origins) {
        if (!value.inputs.some(([inputId]) => inputId === id) || origins.has(id)) {
          throw new QueueStorageError('Corrupt');
        }
        origins.set(id, origin);
      }
      return InputQueue.restoreWithPausedInputs(value.conversation, value.revision, value.paused, value.inputs.map(([id, text]) => ({
        id,
        text,
        userInput: userInputs.get(id) ?? [],
        origin: origins.get(id) ?? null,
      })), value.preparing, value.paused_inputs);
    } catch {
      throw new QueueStorageError('Corrupt');
    }
  },
};

export function validateAdmissionSnapshot(json: string, conversation: string, inputId: string, expectedRevision: bigint): void {
  const result = Snapshot.decode(json, conversation);
  const delta = result.revision() >= expectedRevision ? result.revision() - expectedRevision : null;
  if (delta !== 1n && delta !== 2n || result.preparing() !== null || result.inputs().some(input => input.id === inputId) || delta === 2n && result.paused()) {
    throw new QueueStorageError('Corrupt');
  }
}

export async function requireOpen(db: Connection, conversation: string): Promise<void> {
  try {
    await editBody.requireOpenSql(db, conversation);
  } catch (cause) {
    if (cause instanceof SqlRepositoryError) {
      throw cause.domainOr(new QueueStorageError('Storage'));
    }
    throw cause;
  }
}

export async function load(db: Connection, conversation: string): Promise<InputQueue> {
  try {
    return await editBody.loadSql(db, conversation);
  } catch (cause) {
    if (cause instanceof SqlRepositoryError) {
      throw cause.domainOr(new QueueStorageError('Storage'));
    }
    throw cause;
  }
}

export async function immediate<T>(db: Connection, operation: () => Promise<T>): Promise<T> {
  try {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const value = await operation();
      await db.exec('COMMIT');
      return value;
    } finally {
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { /* Original Transaction Drop. */
          /* Original Transaction Drop. */
        }
      }
    }
  } catch (cause) {
    if (cause instanceof QueueStorageError)
      throw cause;
    if (cause instanceof QueueError)
      throw QueueStorageError.fromQueue(cause);
    throw new QueueStorageError('Storage');
  }
}

export function readChecked(db: Connection, conversation: string, authorize: (db: Connection) => Promise<void>): Promise<InputQueue> {
  return immediate(db, async () => {
    await requireOpen(db, conversation);
    await authorize(db);
    return load(db, conversation);
  });
}

export function applyChecked(db: Connection, conversation: string, request: string, revision: bigint, edit: QueueEdit, authorize: (db: Connection) => Promise<void>): Promise<InputQueue> {
  return immediate(db, async () => {
    try {
      return await editBody.applyInTxSql(db, conversation, request, revision, edit, async (db) => {
        try {
          await authorize(db);
        } catch (cause) {
          if (cause instanceof QueueStorageError)
            throw SqlRepositoryError.domain(cause);
          throw cause;
        }
      });
    } catch (cause) {
      if (cause instanceof SqlRepositoryError) {
        throw cause.domainOr(new QueueStorageError('Storage'));
      }
      throw cause;
    }
  });
}
const bindingValue = (value: ConversationBinding | null): JsonValue => value === null ? null : writeShape(ConversationBindingSerde.shape, value);
const userValues = (values: readonly UserInput[]): JsonValue => values.map(value => writeShape(UserInputSerde.shape, value));

export function commandJson(revision: bigint, edit: QueueEdit): string {
  let value: JsonValue;
  switch (edit.kind) {
    case 'restore':
      value = [
        "restore",
        edit.input.id,
        edit.sourceId,
        edit.index,
        edit.input.text,
        bindingValue(edit.input.origin),
        userValues(edit.input.userInput),
        edit.paused,
      ];
      break;
    case 'add':
      value = edit.input.userInput.length !== 0 ? [
        "add",
        edit.input.id,
        edit.input.text,
        bindingValue(edit.input.origin),
        userValues(edit.input.userInput),
      ] : edit.input.origin !== null ? ['add', edit.input.id, edit.input.text, bindingValue(edit.input.origin)] : ['add', edit.input.id, edit.input.text];
      break;
    case 'update':
      value = edit.userInput.length !== 0 ? ['update', edit.id, edit.text, userValues(edit.userInput)] : ['update', edit.id, edit.text];
      break;
    case 'remove':
      value = ['remove', edit.id];
      break;
    case 'reorder':
      value = ['reorder', [...edit.ids]];
      break;
    case 'pause':
      value = ['pause'];
      break;
    case 'resume':
      value = ['resume'];
      break;
    case 'pauseInput':
      value = ['pauseInput', edit.id];
      break;
    case 'resumeInput':
      value = ['resumeInput', edit.id];
      break;
    case 'prepare':
      value = ['prepare', edit.id];
      break;
    case 'admitted':
      value = ['admitted', edit.id];
      break;
    case 'release':
      value = ['release', edit.id];
      break;
  }
  return new TextDecoder().decode(encodeCanonicalJsonValue([1n, revision, value]));
}
