// Original context_windows/rollback.rs, c54f796: rollback marker and surviving pointer share the journal transaction.
import { checkpoint } from '@research-assistant/agent-core/context';
import type { AgentEvent } from '@research-assistant/agent-core/protocol';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { JournalError } from '../journal.mts';
import { ContextWindowError, readProjection, readActive, MAX_CHECKPOINT_BYTES } from '../context-windows.mts';
import { recordRemovedIn } from '../search-visibility.mts';
import { readPrevious } from './fork.mts';
import * as sessionStart from './session-start.mts';

function mapped(cause: unknown): JournalError {
  return new JournalError(cause instanceof ContextWindowError && cause.code !== 'Storage' ? 'Corrupt' : 'Unavailable');
}

export async function applyIn(db: Connection, event: AgentEvent): Promise<void> {
  const id = event.conversationId();
  let history;
  try {
    history = await readProjection(db, id);
  } catch (cause) {
    throw mapped(cause);
  }
  const before = [...history.turnOrder()];
  try {
    history.apply(event);
  } catch {
    throw new JournalError('InvalidInput');
  }
  await recordRemovedIn(db, event, before, history);
  let active;
  try {
    active = await readActive(db, id);
  } catch (cause) {
    throw mapped(cause);
  }
  let current: checkpoint.ContextCheckpoint | null = null;
  if (active !== null) {
    try {
      current = await readPrevious(db, id, active.window_id);
    } catch {
      throw new JournalError('Corrupt');
    }
  }
  let selected: string | null = null;
  let newer = (1n << 64n) - 1n;
  let bytes = 0;
  const seen = new Set<string>();
  while (current !== null) {
    if (seen.has(current.window_id) || current.source_watermark > newer) {
      throw new JournalError('Corrupt');
    }
    seen.add(current.window_id);
    newer = current.source_watermark;
    try {
      bytes += checkpoint.ContextCheckpointSerde.encode(current).length;
    } catch {
      throw new JournalError('Corrupt');
    }
    if (bytes > MAX_CHECKPOINT_BYTES)
      throw new JournalError('Corrupt');
    const turn = history.turn(current.turn_id);
    if (turn !== undefined) {
      if (!ownedValueEqual(turn.model, current.binding.model) || current.source_watermark >= event.seq()) {
        throw new JournalError('Corrupt');
      }
      try {
        history.contextTail(current.source_watermark);
      } catch {
        throw new JournalError('Corrupt');
      }
      selected ??= current.window_id;
    }
    if (current.previous_window_id === null) {
      current = null;
    } else {
      try {
        current = await readPrevious(db, id, current.previous_window_id);
      } catch {
        throw new JournalError('Corrupt');
      }
    }
  }
  try {
    if (selected !== null) {
      await db.run('update agent_active_context_windows set window_id=?2 where conversation_id=?1', [id, selected]);
    } else {
      await db.run('delete from agent_active_context_windows where conversation_id=?1', [id]);
    }
  } catch {
    throw new JournalError('Unavailable');
  }
  try {
    await sessionStart.clear(db, id);
  } catch (cause) {
    throw mapped(cause);
  }
}
