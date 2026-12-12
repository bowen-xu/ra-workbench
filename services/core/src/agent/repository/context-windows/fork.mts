// Original context_windows/fork.rs, c54f796. Codex compact_resume_fork e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { randomUUID } from 'node:crypto';
import { checkpoint, token_budget } from '@research-assistant/agent-core/context';
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { ownedValueEqual, isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { integer } from '../journal.mts';
import { ContextWindowError, readActive, readProjection, MAX_CHECKPOINT_BYTES } from '../context-windows.mts';
import * as fragments from '../context-fragments.mts';
import * as hookFork from '../compaction-hook-audit/context/fork.mts';
import { uuid } from './identity.mts';

function mapped(cause: unknown): CatalogError {
  return new CatalogError(cause instanceof ContextWindowError && cause.code !== 'Storage' ? 'Corrupt' : 'Unavailable');
}

export async function inheritForFork(db: Connection, parent: string, child: string, end: bigint): Promise<void> {
  let supported: boolean;
  try {
    supported = integer((await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_context_checkpoints') as present"))?.present) !== 0n;
  } catch {
    throw new CatalogError('Unavailable');
  }
  if (!supported)
    return;
  let active, history;
  try {
    active = await readActive(db, parent);
    history = await readProjection(db, child);
  } catch (cause) {
    throw mapped(cause);
  }
  if (history.seq() !== end || history.activeTurn() !== null) {
    throw new CatalogError('Corrupt');
  }
  let current = active === null ? null : await readPrevious(db, parent, active.window_id);
  const seen = new Set<string>();
  const selected: checkpoint.ContextCheckpoint[] = [];
  let bytes = 0, newer = (1n << 64n) - 1n;
  while (current !== null) {
    if (seen.has(current.window_id) || current.source_watermark > newer) {
      throw new CatalogError('Corrupt');
    }
    seen.add(current.window_id);
    newer = current.source_watermark;
    try {
      bytes += checkpoint.ContextCheckpointSerde.encode(current).length;
    } catch {
      throw new CatalogError('Corrupt');
    }
    if (bytes > MAX_CHECKPOINT_BYTES)
      throw new CatalogError('TooLarge');
    const turn = history.turn(current.turn_id);
    if (turn !== undefined) {
      if (current.source_watermark > end || !ownedValueEqual(current.binding.model, turn.model)) {
        throw new CatalogError('Corrupt');
      }
      try {
        history.contextTail(current.source_watermark);
      } catch {
        throw new CatalogError('Corrupt');
      }
      selected.push(structuredClone(current));
    }
    current = current.previous_window_id === null ? null : await readPrevious(db, parent, current.previous_window_id);
  }
  const windowIds = new Map(selected.map(value => [value.window_id, randomUUID()]));
  await fragments.inheritForFork(db, parent, child, end, new Map(windowIds));
  let previous: string | null = null;
  for (const source of selected.reverse()) {
    const current = windowIds.get(source.window_id);
    if (current === undefined)
      throw new CatalogError('Corrupt');
    let value = await rebindMetadata(db, source, child, current, previous);
    value = {
      ...value,
      conversation_id: child,
      window_id: current,
      previous_window_id: previous,
    };
    try {
      checkpoint.validateContextCheckpoint(value, BigInt(MAX_CHECKPOINT_BYTES));
    } catch {
      throw new CatalogError('Corrupt');
    }
    let encoded;
    try {
      encoded = new TextDecoder().decode(checkpoint.ContextCheckpointSerde.encode(value));
    } catch {
      throw new CatalogError('Corrupt');
    }
    try {
      await db.run('insert into agent_context_checkpoints(id,conversation_id,turn_id,source_watermark,previous_window_id,schema_version,checkpoint_json) values(?1,?2,?3,?4,?5,?6,?7)', [
        current,
        child,
        value.turn_id,
        value.source_watermark,
        previous,
        value.schema_version,
        encoded,
      ]);
    } catch {
      throw new CatalogError('Unavailable');
    }
    previous = current;
  }
  await hookFork.inherit(db, parent, child, end, windowIds);
  if (previous !== null) {
    try {
      await db.run('insert into agent_active_context_windows(conversation_id,window_id) values(?1,?2)', [child, previous]);
    } catch {
      throw new CatalogError('Unavailable');
    }
  }
}

async function root(db: Connection, conversation: string): Promise<string> {
  try {
    const row = await db.get('select window_id from agent_initial_context_windows where conversation_id=?1', [conversation]);
    const id = uuid(row?.window_id);
    if (isNilUuid(id) || id[14] !== '7')
      throw new Error();
    return id;
  } catch {
    throw new CatalogError('Corrupt');
  }
}

async function rebindMetadata(db: Connection, value: checkpoint.ContextCheckpoint, child: string, current: string, previous: string | null): Promise<checkpoint.ContextCheckpoint> {
  if (value.canonical_context === null)
    return value;
  let found = false;
  const messages: checkpoint.StoredMessage[] = [];
  for (const message of value.canonical_context.messages) {
    if (message.role !== 'developer') {
      messages.push(message);
      continue;
    }
    let metadata;
    try {
      metadata = token_budget.TokenBudgetContext.fromBody(message.text);
    } catch {
      throw new CatalogError('Corrupt');
    }
    if (metadata === null) {
      messages.push(message);
      continue;
    }
    if (found || metadata.conversation_id !== value.conversation_id || metadata.window_id !== value.window_id) {
      throw new CatalogError('Corrupt');
    }
    found = true;
    const sourceRoot = await root(db, value.conversation_id);
    if (metadata.first_window_id !== sourceRoot || metadata.previous_window_id !== (value.previous_window_id ?? sourceRoot)) {
      throw new CatalogError('Corrupt');
    }
    const childRoot = await root(db, child);
    const next = new token_budget.TokenBudgetContext({
      ...metadata,
      conversation_id: child,
      first_window_id: childRoot,
      window_id: current,
      previous_window_id: previous ?? childRoot,
    }).intoMessage();
    if (next.kind !== 'developer')
      throw new CatalogError('Corrupt');
    messages.push({ role: 'developer', text: next.text });
  }
  return { ...value, canonical_context: { ...value.canonical_context, messages } };
}

export async function readPrevious(db: Connection, parent: string, id: string): Promise<checkpoint.ContextCheckpoint> {
  let row;
  try {
    row = await db.get('select checkpoint_json,schema_version,turn_id,source_watermark,previous_window_id from agent_context_checkpoints where conversation_id=?1 and id=?2', [parent, id]);
  } catch {
    throw new CatalogError('Unavailable');
  }
  if (row === undefined)
    throw new CatalogError('Corrupt');
  if (typeof row.checkpoint_json !== 'string' || Buffer.byteLength(row.checkpoint_json) > MAX_CHECKPOINT_BYTES) {
    throw new CatalogError('TooLarge');
  }
  let value: checkpoint.ContextCheckpoint;
  try {
    value = checkpoint.ContextCheckpointSerde.decode(Buffer.from(row.checkpoint_json));
    checkpoint.validateContextCheckpoint(value, BigInt(MAX_CHECKPOINT_BYTES));
  } catch {
    throw new CatalogError('Corrupt');
  }
  if (value.conversation_id !== parent || value.window_id !== id || BigInt(value.schema_version) !== integer(row.schema_version) || value.turn_id !== row.turn_id || value.source_watermark !== integer(row.source_watermark) || value.previous_window_id !== row.previous_window_id) {
    throw new CatalogError('Corrupt');
  }
  return value;
}
