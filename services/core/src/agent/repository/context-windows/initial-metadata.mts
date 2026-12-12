// Original context_windows/initial_metadata.rs, c54f796: immutable-journal contributor snapshot, no external memory I/O.
import { token_budget } from '@research-assistant/agent-core/context';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import type { AgentCancellation } from '../../cancellation.mts';
import { ContextWindowError, MAX_CHECKPOINT_BYTES, readProjection, sqlError } from '../context-windows.mts';
import { integer } from '../journal.mts';
import { uuid } from './identity.mts';

export interface Snapshot {
  readonly conversation: string;
  readonly window: string;
  readonly boundary: bigint;
  readonly turn: string;
  readonly body: string;
}

function validate(snapshot: Snapshot): void {
  if (isNilUuid(snapshot.turn) || snapshot.boundary === 0n || Buffer.byteLength(snapshot.body) > MAX_CHECKPOINT_BYTES) {
    throw new ContextWindowError('Invalid');
  }
  let metadata;
  try {
    metadata = token_budget.TokenBudgetContext.fromBody(snapshot.body);
  } catch {
    throw new ContextWindowError('Invalid');
  }
  if (metadata === null || metadata.conversation_id !== snapshot.conversation || metadata.first_window_id !== snapshot.window || metadata.window_id !== snapshot.window || metadata.previous_window_id !== null || snapshot.window[14] !== '7') {
    throw new ContextWindowError('Invalid');
  }
}

export async function read(db: Connection, conversation: string, window: string, through: bigint): Promise<Snapshot | null> {
  const history = await readProjection(db, conversation);
  if (through > 0x7fffffffffffffffn)
    throw new ContextWindowError('Invalid');
  try {
    const rows = await db.all('select boundary_seq,turn_id,body from agent_initial_window_metadata where conversation_id=?1 and window_id=?2 and boundary_seq<=?3 order by boundary_seq desc', [conversation, window, through]);
    let bytes = 0;
    for (const row of rows) {
      if (typeof row.body !== 'string')
        throw new ContextWindowError('Storage');
      const snapshot = {
        conversation,
        window,
        boundary: integer(row.boundary_seq),
        turn: uuid(row.turn_id),
        body: row.body,
      };
      bytes += Buffer.byteLength(snapshot.body);
      if (bytes > MAX_CHECKPOINT_BYTES)
        throw new ContextWindowError('Invalid');
      validate(snapshot);
      if (history.turn(snapshot.turn) !== undefined)
        return snapshot;
    }
    return null;
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function record(db: Connection, snapshot: Snapshot, signal: AgentCancellation): Promise<string> {
  validate(snapshot);
  try {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const history = await readProjection(db, snapshot.conversation);
      if (history.activeTurn() !== snapshot.turn) {
        throw new ContextWindowError('Inactive');
      }
      const row = await db.get('select durable_count,archived from agent_conversations where id=?1', [snapshot.conversation]);
      if (row === undefined)
        throw new ContextWindowError('Storage');
      if (integer(row.archived) !== 0n)
        throw new ContextWindowError('Inactive');
      if (integer(row.durable_count) !== history.seq()) {
        throw new ContextWindowError('Conflict');
      }
      const root = await db.get('select window_id from agent_initial_context_windows where conversation_id=?1', [snapshot.conversation]);
      const pointer = integer((await db.get('select exists(select 1 from agent_active_context_windows where conversation_id=?1) as present', [snapshot.conversation]))?.present) !== 0n;
      if (root?.window_id !== snapshot.window || pointer) {
        throw new ContextWindowError('Conflict');
      }
      const saved = await read(db, snapshot.conversation, snapshot.window, history.seq());
      if (saved !== null)
        return saved.body;
      if (snapshot.boundary !== history.seq()) {
        throw new ContextWindowError('Conflict');
      }
      await db.run('insert into agent_initial_window_metadata(conversation_id,window_id,boundary_seq,turn_id,body) values(?1,?2,?3,?4,?5)', [
        snapshot.conversation,
        snapshot.window,
        snapshot.boundary,
        snapshot.turn,
        snapshot.body,
      ]);
      const permitted = await signal.commitIfActive(async () => {
        try {
          await db.exec('COMMIT');
          return { ok: true as const, value: undefined };
        } catch (cause) {
          return { ok: false as const, error: cause };
        }
      });
      if (!permitted.ok)
        throw new ContextWindowError('Canceled');
      if (!permitted.value.ok)
        throw permitted.value.error;
      return snapshot.body;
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
    throw sqlError(cause);
  }
}
/** Original inherit_for_fork: caller retains the child publication transaction. Old fixtures cannot have a snapshot without this table. */
export async function inheritForFork(db: Connection, parent: string, root: string, child: string, childRoot: string, end: bigint): Promise<void> {
  let supported: boolean;
  try {
    const row = await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_initial_window_metadata')", []);
    if (row === undefined)
      throw new ContextWindowError('Storage');
    supported = integer(Object.values(row)[0]) !== 0n;
  } catch (cause) {
    throw sqlError(cause);
  }
  if (!supported)
    return;
  const snapshot = await read(db, parent, root, end);
  if (snapshot === null)
    return;
  if ((await readProjection(db, child)).turn(snapshot.turn) === undefined) {
    throw new ContextWindowError('Invalid');
  }
  let previous;
  try {
    previous = token_budget.TokenBudgetContext.fromBody(snapshot.body);
  } catch {
    throw new ContextWindowError('Invalid');
  }
  if (previous === null)
    throw new ContextWindowError('Invalid');
  const metadata = new token_budget.TokenBudgetContext({
    ...previous,
    conversation_id: child,
    first_window_id: childRoot,
    window_id: childRoot,
  });
  const message = metadata.intoMessage();
  if (message.kind !== 'developer')
    throw new ContextWindowError('Invalid');
  await txInsert(db, child, childRoot, snapshot.boundary, snapshot.turn, message.text);
}

async function txInsert(db: Connection, conversation: string, window: string, boundary: bigint, turn: string, body: string): Promise<void> {
  if (boundary > 0x7fffffffffffffffn)
    throw new ContextWindowError('Invalid');
  try {
    await db.run('insert into agent_initial_window_metadata(conversation_id,window_id,boundary_seq,turn_id,body) values(?1,?2,?3,?4,?5)', [conversation, window, boundary, turn, body]);
  } catch (cause) {
    throw sqlError(cause);
  }
}
