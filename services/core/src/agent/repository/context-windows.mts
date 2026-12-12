// Original agent/repository/context_windows.rs, c54f796: full windows retain the existing journal/SQLite owner.
import { checkpoint } from '@research-assistant/agent-core/context';
import { ConversationProjection, decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import type { AgentCancellation } from '../cancellation.mts';
import { integer } from './journal.mts';
import * as sessionStart from './context-windows/session-start.mts';

export * as identity from './context-windows/identity.mts';
export * as initialMetadata from './context-windows/initial-metadata.mts';
export * as installManaged from './context-windows/install-managed.mts';
export * as sessionStart from './context-windows/session-start.mts';
export { inheritForFork } from './context-windows/fork.mts';
export { applyIn as rollbackIn } from './context-windows/rollback.mts';
export type ContextCheckpoint = checkpoint.ContextCheckpoint;
export const MAX_CHECKPOINT_BYTES = 8 * 1024 * 1024;
const MESSAGES = {
  Storage: 'context checkpoint storage unavailable',
  Invalid: 'context checkpoint is invalid or corrupt',
  Conflict: 'context checkpoint history or active window changed',
  Inactive: 'context checkpoint task is no longer active',
  Canceled: 'context checkpoint installation canceled',
} as const;

export class ContextWindowError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
    this.name = 'ContextWindowError';
  }
}
export type Installation = {
  readonly kind: 'installed';
} | {
  readonly kind: 'alreadyInstalled';
  readonly active: boolean;
};

export function sqlError(cause: unknown): ContextWindowError {
  return cause instanceof ContextWindowError ? cause : new ContextWindowError('Storage');
}

export function encode(value: ContextCheckpoint): string {
  try {
    return new TextDecoder().decode(checkpoint.ContextCheckpointSerde.encode(value));
  } catch {
    throw new ContextWindowError('Invalid');
  }
}

export function validate(value: ContextCheckpoint): void {
  try {
    checkpoint.validateContextCheckpoint(value, BigInt(MAX_CHECKPOINT_BYTES));
  } catch {
    throw new ContextWindowError('Invalid');
  }
}

export async function install(db: Connection, value: ContextCheckpoint): Promise<Installation> {
  return installOwned(db, value, value.source_watermark, null);
}

export async function installOwned(db: Connection, value: ContextCheckpoint, revision: bigint, cancellation: AgentCancellation | null): Promise<Installation> {
  try {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const result = await installIn(db, value, revision);
      if (result.kind === 'installed') {
        const commit = async () => {
          try {
            await db.exec('COMMIT');
            return { ok: true as const, value: undefined };
          } catch (cause) {
            return { ok: false as const, error: cause };
          }
        };
        const permitted = cancellation === null ? { ok: true as const, value: await commit() } : await cancellation.commitIfActive(commit);
        if (!permitted.ok)
          throw new ContextWindowError('Canceled');
        if (!permitted.value.ok)
          throw permitted.value.error;
      }
      return result;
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

export async function installIn(db: Connection, value: ContextCheckpoint, revision: bigint): Promise<Installation> {
  validate(value);
  if (value.source_watermark > revision)
    throw new ContextWindowError('Invalid');
  const encoded = encode(value), id = value.conversation_id;
  try {
    const activeRow = await db.get('select window_id from agent_active_context_windows where conversation_id=?1', [id]);
    const active = activeRow === undefined ? null : String(activeRow.window_id);
    const old = await db.get('select conversation_id,checkpoint_json from agent_context_checkpoints where id=?1', [value.window_id]);
    if (old !== undefined) {
      if (old.conversation_id !== id || old.checkpoint_json !== encoded) {
        throw new ContextWindowError('Conflict');
      }
      return { kind: 'alreadyInstalled', active: active === value.window_id };
    }
    if (active !== value.previous_window_id) {
      throw new ContextWindowError('Conflict');
    }
    if (active !== null && value.source_watermark < integer((await db.get('select source_watermark from agent_context_checkpoints where id=?1', [active]))?.source_watermark)) {
      throw new ContextWindowError('Conflict');
    }
    const state = await db.get('select durable_count,archived from agent_conversations where id=?1', [id]);
    if (state === undefined || integer(state.archived) !== 0n) {
      throw new ContextWindowError('Inactive');
    }
    const watermark = integer(state.durable_count);
    if (watermark !== revision)
      throw new ContextWindowError('Conflict');
    const projection = await readProjection(db, id), turn = projection.turn(value.turn_id);
    if (projection.seq() !== watermark || projection.activeTurn() !== value.turn_id || turn === undefined || !ownedValueEqual(turn.model, value.binding.model)) {
      throw new ContextWindowError('Inactive');
    }
    await db.run('insert into agent_context_checkpoints(id,conversation_id,turn_id,source_watermark,previous_window_id,schema_version,checkpoint_json) values(?1,?2,?3,?4,?5,?6,?7)', [
      value.window_id,
      id,
      value.turn_id,
      value.source_watermark,
      value.previous_window_id,
      value.schema_version,
      encoded,
    ]);
    await db.run('insert into agent_active_context_windows(conversation_id,window_id) values(?1,?2) on conflict(conversation_id) do update set window_id=excluded.window_id', [id, value.window_id]);
    await sessionStart.enqueue(db, value);
    return { kind: 'installed' };
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function readActive(db: Connection, conversation: string): Promise<ContextCheckpoint | null> {
  if (isNilUuid(conversation))
    throw new ContextWindowError('Invalid');
  try {
    const row = await db.get('select w.window_id,c.checkpoint_json,c.schema_version from agent_active_context_windows w join agent_context_checkpoints c on c.id=w.window_id and c.conversation_id=w.conversation_id where w.conversation_id=?1', [conversation]);
    if (row === undefined)
      return null;
    if (typeof row.checkpoint_json !== 'string' || Buffer.byteLength(row.checkpoint_json) > MAX_CHECKPOINT_BYTES) {
      throw new ContextWindowError('Invalid');
    }
    let value: ContextCheckpoint;
    try {
      value = checkpoint.ContextCheckpointSerde.decode(Buffer.from(row.checkpoint_json));
    } catch {
      throw new ContextWindowError('Invalid');
    }
    validate(value);
    if (BigInt(value.schema_version) !== integer(row.schema_version) || value.conversation_id !== conversation || value.window_id !== row.window_id) {
      throw new ContextWindowError('Invalid');
    }
    return value;
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function isAncestor(db: Connection, conversation: string, active: string, candidate: string): Promise<boolean> {
  if ([conversation, active, candidate].some(isNilUuid)) {
    throw new ContextWindowError('Invalid');
  }
  try {
    return integer((await db.get('with recursive ancestors(id) as (select ?2 union select c.previous_window_id from agent_context_checkpoints c join ancestors a on c.id=a.id where c.conversation_id=?1 and c.previous_window_id is not null) select exists(select 1 from ancestors where id=?3) as found', [conversation, active, candidate]))?.found) !== 0n;
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function readProjection(db: Connection, conversation: string): Promise<ConversationProjection> {
  const projection = new ConversationProjection(conversation);
  try {
    for (const row of await db.all('select payload_json from agent_items where conversation_id=?1 order by ordinal', [conversation])) {
      try {
        if (typeof row.payload_json !== 'string') {
          throw new ContextWindowError('Invalid');
        }
        projection.apply(decodeAgentEvent(row.payload_json));
      } catch {
        throw new ContextWindowError('Invalid');
      }
    }
    return projection;
  } catch (cause) {
    throw sqlError(cause);
  }
}
