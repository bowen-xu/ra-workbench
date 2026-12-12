// Original repository/context_fragments.rs, c54f796: trusted developer contributors remain outside chat history.
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import { isNilUuid, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { Connection } from '../../storage/connection.mts';
import * as windows from './context-windows.mts';
import { ContextWindowError as E } from './context-windows.mts';

export * as managed from './context-fragments/managed.mts';
export { inheritForFork } from './context-fragments/fork.mts';
export const fragmentSerde = defineSerde<readonly string[]>({ kind: 'array', item: { kind: 'string' } });

export interface FragmentBatch {
  readonly conversation_id: string;
  readonly window_id: string;
  readonly boundary_seq: bigint;
  readonly turn_id: string;
  readonly anchor_item_id: string;
  readonly fragments: readonly string[];
}
export type Recording = 'Recorded' | 'AlreadyRecorded';

export function validate(batch: FragmentBatch): void {
  if ([batch.conversation_id, batch.window_id, batch.turn_id, batch.anchor_item_id].some(isNilUuid) || batch.boundary_seq === 0n || batch.fragments.length < 1 || batch.fragments.length > 2 || batch.fragments.some(text => rustTrim(text) === '') || batch.fragments.reduce((sum, text) => sum + utf8Length(text), 0n) > 8192n) {
    throw new E('Invalid');
  }
}

export function anchorValid(history: ConversationProjection, batch: FragmentBatch): boolean {
  const turn = history.turn(batch.turn_id);
  const item = turn?.items.get(batch.anchor_item_id);
  return turn !== undefined && turn.taskKind === 'regular' && item !== undefined && item.completed && ['assistantMessage', 'toolResult'].includes(item.kind.type);
}

export async function record(db: Connection, batch: FragmentBatch): Promise<Recording> {
  try {
    await db.exec('BEGIN IMMEDIATE');
    const result = await recordIn(db, batch);
    await db.exec(result === 'Recorded' ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (cause) {
    await db.exec('ROLLBACK');
    throw cause instanceof E ? cause : new E('Storage');
  }
}

export async function recordIn(db: Connection, batch: FragmentBatch): Promise<Recording> {
  validate(batch);
  if (batch.boundary_seq > 0x7fffffffffffffffn)
    throw new E('Invalid');
  const history = await windows.readProjection(db, batch.conversation_id);
  if (history.activeTurn() !== batch.turn_id || !anchorValid(history, batch)) {
    throw new E('Inactive');
  }
  try {
    const row = await db.get('select durable_count,archived from agent_conversations where id=?1', [batch.conversation_id]);
    if (row === undefined)
      throw new Error();
    if (row.archived)
      throw new E('Inactive');
    const count = BigInt(row.durable_count as bigint);
    const encoded = new TextDecoder().decode(fragmentSerde.encode(batch.fragments));
    const previous = await db.get('select turn_id,anchor_item_id,fragments_json from agent_context_fragments where conversation_id=?1 and window_id=?2 and boundary_seq=?3', [batch.conversation_id, batch.window_id, batch.boundary_seq]);
    if (previous !== undefined) {
      if (previous.turn_id !== batch.turn_id || previous.anchor_item_id !== batch.anchor_item_id || previous.fragments_json !== encoded) {
        throw new E('Conflict');
      }
      return 'AlreadyRecorded';
    }
    if (count !== batch.boundary_seq || history.seq() !== count) {
      throw new E('Conflict');
    }
    const active = await windows.readActive(db, batch.conversation_id);
    const hasPointer = Boolean((await db.get('select exists(select 1 from agent_active_context_windows where conversation_id=?1) as present', [batch.conversation_id]))?.present);
    if (hasPointer !== (active !== null))
      throw new E('Invalid');
    let current: string;
    if (active !== null) {
      current = active.window_id;
    } else {
      const initial = await db.get('select window_id from agent_initial_context_windows where conversation_id=?1', [batch.conversation_id]);
      if (initial === undefined)
        throw new Error();
      try {
        current = stringifyUuid(parseUuid(String(initial.window_id)));
      } catch {
        throw new E('Invalid');
      }
    }
    if (current !== batch.window_id)
      throw new E('Conflict');
    const turn = history.turn(batch.turn_id);
    if (turn === undefined)
      throw new E('Inactive');
    const position = turn.itemOrder.indexOf(batch.anchor_item_id);
    if (position === -1)
      throw new E('Invalid');
    if (turn.itemOrder.slice(position + 1).some(id => {
      const item = turn.items.get(id);
      return item === undefined || !item.completed || item.kind.type !== 'userMessage';
    })) {
      throw new E('Invalid');
    }
    if ([...turn.items.values()].some(item => {
      const kind = item.kind;
      return kind.type === 'toolCall' && ![...turn.items.values()].some(result => result.kind.type === 'toolResult' && result.kind.callId === kind.callId && result.completed);
    })) {
      throw new E('Invalid');
    }
    await db.run('insert into agent_context_fragments(conversation_id,window_id,boundary_seq,turn_id,anchor_item_id,fragments_json) values(?1,?2,?3,?4,?5,?6)', [
      batch.conversation_id,
      batch.window_id,
      batch.boundary_seq,
      batch.turn_id,
      batch.anchor_item_id,
      encoded,
    ]);
    return 'Recorded';
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}

export async function read(db: Connection, conversation: string, window: string, after: bigint): Promise<FragmentBatch[]> {
  const history = await windows.readProjection(db, conversation);
  try {
    const rows = await db.all('select boundary_seq,turn_id,anchor_item_id,fragments_json from agent_context_fragments where conversation_id=?1 and window_id=?2 and boundary_seq>?3 order by boundary_seq', [conversation, window, after]);
    let bytes = 0n;
    const result: FragmentBatch[] = [];
    for (const row of rows) {
      const encoded = String(row.fragments_json);
      bytes += utf8Length(encoded);
      if (bytes > BigInt(windows.MAX_CHECKPOINT_BYTES))
        throw new E('Invalid');
      let batch;
      try {
        batch = {
          conversation_id: conversation,
          window_id: window,
          boundary_seq: BigInt(row.boundary_seq as bigint),
          turn_id: stringifyUuid(parseUuid(String(row.turn_id))),
          anchor_item_id: stringifyUuid(parseUuid(String(row.anchor_item_id))),
          fragments: fragmentSerde.decode(Buffer.from(encoded)),
        };
      } catch {
        throw new E('Invalid');
      }
      validate(batch);
      if (batch.boundary_seq > history.seq())
        throw new E('Invalid');
      if (history.turn(batch.turn_id) === undefined)
        continue;
      if (!anchorValid(history, batch))
        throw new E('Invalid');
      result.push(batch);
    }
    return result;
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}
