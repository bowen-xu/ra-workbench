// Original input_queue/edit.rs, c54f796: queue edit body; caller owns BEGIN/rollback/proof/COMMIT.
import { InputQueue, QueueError, type QueueEdit } from '@research-assistant/agent-core/input-queue';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { integer } from '../journal.mts';
import { SqlRepositoryError } from '../sql-error.mts';
import { QueueStorageError, Snapshot, commandJson } from '../input-queue.mts';
import { restoreOriginSql } from './restore.mts';
import { requireEditUnclaimed } from './handoff-guard.mts';

export type QueueSqlError = SqlRepositoryError<QueueStorageError>;
export const QueueSqlError = SqlRepositoryError;
const domain = (error: QueueStorageError | QueueError): QueueSqlError => SqlRepositoryError.domain(error instanceof QueueError ? QueueStorageError.fromQueue(error) : error);

function sql(cause: unknown): QueueSqlError {
  return cause instanceof SqlRepositoryError ? cause : SqlRepositoryError.sql(cause instanceof Error ? cause : new Error(String(cause)));
}

export async function requireOpenSql(db: Connection, conversation: string): Promise<void> {
  if (isNilUuid(conversation))
    throw domain(new QueueError('Invalid'));
  try {
    if (integer((await db.get('select exists(select 1 from agent_conversations where id=?1 and archived=0) as present', [conversation]))?.present) === 0n) {
      throw domain(new QueueStorageError('Closed'));
    }
  } catch (cause) {
    throw sql(cause);
  }
}

export async function loadSql(db: Connection, conversation: string): Promise<InputQueue> {
  try {
    const row = await db.get('select revision,snapshot_json from agent_input_queues where conversation_id=?1', [conversation]);
    if (row === undefined) {
      try {
        return InputQueue.new(conversation);
      } catch (cause) {
        if (cause instanceof QueueError)
          throw domain(cause);
        throw cause;
      }
    }
    let queue: InputQueue;
    try {
      if (typeof row.snapshot_json !== 'string')
        throw new Error();
      queue = Snapshot.decode(row.snapshot_json, conversation);
    } catch (cause) {
      if (cause instanceof QueueStorageError)
        throw domain(cause);
      throw cause;
    }
    if (integer(row.revision) !== queue.revision()) {
      throw domain(new QueueStorageError('Corrupt'));
    }
    return queue;
  } catch (cause) {
    throw sql(cause);
  }
}

export async function readEditReceiptSql(db: Connection, conversation: string, request: string): Promise<readonly [string, InputQueue] | null> {
  try {
    const row = await db.get('select conversation_id,command_json,result_json from agent_input_queue_receipts where request_id=?1', [request]);
    if (row === undefined)
      return null;
    if (row.conversation_id !== conversation) {
      throw domain(new QueueError('Conflict'));
    }
    if (typeof row.command_json !== 'string' || typeof row.result_json !== 'string') {
      throw new Error('Invalid column type');
    }
    try {
      return [row.command_json, Snapshot.decode(row.result_json, conversation)];
    } catch (cause) {
      if (cause instanceof QueueStorageError)
        throw domain(cause);
      throw cause;
    }
  } catch (cause) {
    throw sql(cause);
  }
}

function legacyAddMatches(prior: string, saved: InputQueue, revision: bigint, edit: QueueEdit): boolean {
  return edit.kind === 'add' && edit.input.origin !== null && saved.inputs().some(old => old.id === edit.input.id && old.text === edit.input.text && old.origin === null) && prior === commandJson(revision, { ...edit, input: { ...edit.input, origin: null } });
}

export function readFrozenEditSql(db: Connection, conversation: string, request: string, revision: bigint, edit: QueueEdit): Promise<InputQueue | null> {
  return readEquivalentEditSql(db, conversation, request, revision, edit, false);
}

export function readLegacyEditSql(db: Connection, conversation: string, request: string, revision: bigint, edit: QueueEdit): Promise<InputQueue | null> {
  return readEquivalentEditSql(db, conversation, request, revision, edit, true);
}

async function readEquivalentEditSql(db: Connection, conversation: string, request: string, revision: bigint, edit: QueueEdit, legacy: boolean): Promise<InputQueue | null> {
  const receipt = await readEditReceiptSql(db, conversation, request);
  if (receipt === null)
    return null;
  const [command, saved] = receipt;
  if (revision === (1n << 64n) - 1n || saved.revision() !== revision + 1n) {
    throw domain(new QueueStorageError('Corrupt'));
  }
  if (edit.kind === 'restore') {
    const inputId = edit.input.id;
    const restored = saved.inputs().find(old => old.id === inputId);
    if (restored === undefined)
      throw domain(new QueueStorageError('Corrupt'));
    if (edit.input.text !== restored.text || !ownedValueEqual(edit.input.userInput, restored.userInput)) {
      throw domain(new QueueError('Conflict'));
    }
    edit = {
      ...edit,
      input: { ...edit.input, origin: structuredClone(restored.origin) },
      paused: saved.inputPaused(edit.input.id),
    };
  }
  const oldAdd = legacy && legacyAddMatches(command, saved, revision, edit);
  if (command !== commandJson(revision, edit) && !oldAdd) {
    throw domain(new QueueError('Conflict'));
  }
  if (!effectMatches(saved, edit, oldAdd)) {
    throw domain(new QueueStorageError('Corrupt'));
  }
  return saved;
}

function effectMatches(queue: InputQueue, edit: QueueEdit, oldAdd: boolean): boolean {
  switch (edit.kind) {
    case 'add': {
      const saved = queue.inputs().at(-1);
      return saved !== undefined && saved.id === edit.input.id && saved.text === edit.input.text && ownedValueEqual(saved.userInput, edit.input.userInput) && (ownedValueEqual(saved.origin, edit.input.origin) || oldAdd && saved.origin === null);
    }
    case 'restore': return queue.preparing() === null && !queue.inputs().some(saved => saved.id === edit.sourceId) && ownedValueEqual(queue.inputs()[Math.min(Number(edit.index), Math.max(queue.inputs().length - 1, 0))], edit.input) && queue.inputPaused(edit.input.id) === edit.paused;
    case 'update': return queue.inputs().some(saved => saved.id === edit.id && saved.text === edit.text && ownedValueEqual(saved.userInput, edit.userInput));
    case 'remove': return !queue.inputs().some(saved => saved.id === edit.id);
    case 'reorder': return queue.preparing() === null && ownedValueEqual(queue.inputs().map(saved => saved.id), edit.ids);
    case 'pause': return queue.paused();
    case 'resume': return !queue.paused();
    case 'pauseInput': return queue.inputPaused(edit.id);
    case 'resumeInput': return !queue.inputPaused(edit.id);
    case 'prepare': return queue.preparing() === edit.id;
    case 'admitted': return queue.preparing() === null && !queue.inputs().some(saved => saved.id === edit.id);
    case 'release': return queue.preparing() === null;
  }
}

export function applyInTxSql(db: Connection, conversation: string, request: string, revision: bigint, edit: QueueEdit, authorize: (db: Connection) => Promise<void>): Promise<InputQueue> {
  return applyInTx(db, conversation, request, revision, edit, authorize, false);
}

export function applyHandoffRemovalInTxSql(db: Connection, conversation: string, request: string, revision: bigint, input: string): Promise<InputQueue> {
  return applyInTx(db, conversation, request, revision, { kind: 'remove', id: input }, async () => { }, true);
}

async function applyInTx(db: Connection, conversation: string, request: string, revision: bigint, edit: QueueEdit, authorize: (db: Connection) => Promise<void>, finishingHandoff: boolean): Promise<InputQueue> {
  try {
    if (isNilUuid(request))
      throw domain(new QueueError('Invalid'));
    await requireOpenSql(db, conversation);
    await authorize(db);
    edit = await restoreOriginSql(db, conversation, edit);
    const command = commandJson(revision, edit);
    const old = await readEditReceiptSql(db, conversation, request);
    if (old !== null) {
      if (old[0] !== command && !legacyAddMatches(old[0], old[1], revision, edit)) {
        throw domain(new QueueError('Conflict'));
      }
      return old[1];
    }
    if (!finishingHandoff)
      await requireEditUnclaimed(db, conversation, edit);
    if (edit.kind === 'admitted')
      throw domain(new QueueError('Invalid'));
    if (edit.kind === 'add' || edit.kind === 'restore') {
      if (integer((await db.get('select exists(select 1 from agent_input_queue_identities where input_id=?1) as present', [edit.input.id]))?.present) !== 0n) {
        throw domain(new QueueError('Conflict'));
      }
      await db.run('insert into agent_input_queue_identities(input_id,conversation_id) values(?1,?2)', [edit.input.id, conversation]);
    }
    let queue: InputQueue;
    try {
      queue = (await loadSql(db, conversation)).apply(revision, edit);
    } catch (cause) {
      if (cause instanceof QueueError || cause instanceof QueueStorageError) {
        throw domain(cause);
      }
      throw cause;
    }
    let snapshot: string;
    try {
      snapshot = Snapshot.encode(queue);
    } catch (cause) {
      if (cause instanceof QueueStorageError)
        throw domain(cause);
      throw cause;
    }
    await db.run('insert into agent_input_queues(conversation_id,revision,snapshot_json) values(?1,?2,?3) on conflict(conversation_id) do update set revision=excluded.revision,snapshot_json=excluded.snapshot_json', [conversation, queue.revision(), snapshot]);
    await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [request, conversation, command, snapshot]);
    return queue;
  } catch (cause) {
    throw sql(cause);
  }
}
