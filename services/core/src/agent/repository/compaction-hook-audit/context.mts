export const MAX_CONTEXT_BYTES = 1024 * 1024;
// Original compaction_hook_audit/context.rs, c54f796: context publication and completion are atomic.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import type { compaction_hooks } from '@research-assistant/agent-core/context';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { Connection } from '../../../storage/connection.mts';
import * as windows from '../context-windows.mts';
import { ContextWindowError as E } from '../context-windows.mts';
import { record } from '../compaction-hook-audit.mts';
import * as handlersOwner from './handlers.mts';
import * as hookSpills from '../hook-spills.mts';

export * as fork from './context/fork.mts';
export const contextsSerde = defineSerde<readonly string[]>({ kind: 'array', item: { kind: 'string' } });

export interface ContextBatch {
  readonly turn_id: string;
  readonly boundary_seq: bigint;
  readonly contexts: readonly string[];
}

export function validate(result: compaction_hooks.CompactionHookResult): void {
  if (result.additional_contexts.length > 256 || result.additional_contexts.reduce((sum, text) => sum + utf8Length(text), 0n) > BigInt(MAX_CONTEXT_BYTES) || result.additional_contexts.length !== 0 && !['continue', 'stop'].includes(result.outcome)) {
    throw new E('Invalid');
  }
}

export function recordResult(db: Connection, request: compaction_hooks.CompactionHookRequest, result: compaction_hooks.CompactionHookResult, at: bigint): Promise<void> {
  return recordResultWithHandlers(db, request, result, at, []);
}

export async function recordResultWithHandlers(db: Connection, request: compaction_hooks.CompactionHookRequest, result: compaction_hooks.CompactionHookResult, at: bigint, handlers: readonly (readonly [string, compaction_hooks.CompactionHookOutcome | null])[]): Promise<void> {
  validate(result);
  if (request.stage !== 'sessionStartCompact' && result.additional_contexts.length !== 0) {
    throw new E('Invalid');
  }
  try {
    await db.exec('BEGIN IMMEDIATE');
    let boundary: readonly [bigint, string] | null = null;
    if (result.additional_contexts.length !== 0) {
      const history = await windows.readProjection(db, request.conversation_id);
      if (history.activeTurn() !== request.turn_id)
        throw new E('Inactive');
      const row = await db.get('select durable_count,archived from agent_conversations where id=?1', [request.conversation_id]);
      if (row === undefined)
        throw new Error();
      if (row.archived)
        throw new E('Inactive');
      const active = await windows.readActive(db, request.conversation_id);
      if (active === null)
        throw new E('Conflict');
      if (!await windows.isAncestor(db, request.conversation_id, active.window_id, request.operation_id) || history.seq() !== BigInt(row.durable_count as bigint)) {
        throw new E('Conflict');
      }
      boundary = [history.seq(), active.window_id];
    }
    await record(db, request, { kind: 'completed', outcome: result.outcome }, at);
    const row = await db.get('select last_insert_rowid() as id');
    const audit = BigInt(row?.id as bigint);
    await handlersOwner.record(db, audit, handlers);
    if (boundary !== null) {
      const [seq, owner] = boundary;
      if (seq > 0x7fffffffffffffffn)
        throw new E('Invalid');
      let encoded;
      try {
        encoded = new TextDecoder().decode(contextsSerde.encode(result.additional_contexts));
      } catch {
        throw new E('Invalid');
      }
      await db.run('insert into agent_compact_hook_contexts(audit_seq,conversation_id,window_id,turn_id,boundary_seq,contexts_json) values(?1,?2,?3,?4,?5,?6)', [audit, request.conversation_id, owner, request.turn_id, seq, encoded]);
      await hookSpills.activate(db, request, audit, seq, result.additional_contexts);
    }
    await db.exec('COMMIT');
  } catch (cause) {
    try {
      await db.exec('ROLLBACK');
    } catch { }
    throw cause instanceof E ? cause : new E('Storage');
  }
}

export async function readCurrent(db: Connection, conversation: string): Promise<ContextBatch[]> {
  const window = await windows.readActive(db, conversation);
  if (window === null)
    return [];
  const history = await windows.readProjection(db, conversation);
  return read(db, conversation, window.window_id, window.source_watermark, history.seq());
}

export async function read(db: Connection, conversation: string, window: string, after: bigint, through: bigint): Promise<ContextBatch[]> {
  const history = await windows.readProjection(db, conversation);
  if (after > 0x7fffffffffffffffn || through > 0x7fffffffffffffffn) {
    throw new E('Invalid');
  }
  try {
    const rows = await db.all('select turn_id,boundary_seq,contexts_json,audit_seq from agent_compact_hook_contexts where conversation_id=?1 and window_id=?2 and boundary_seq>?3 and boundary_seq<=?4 union all select turn_id,boundary_seq,contexts_json,source_audit_seq from agent_inherited_hook_contexts where conversation_id=?1 and window_id=?2 and boundary_seq>?3 and boundary_seq<=?4 order by boundary_seq,audit_seq', [conversation, window, after, through]);
    const result: ContextBatch[] = [];
    for (const row of rows) {
      let batch;
      try {
        batch = {
          turn_id: stringifyUuid(parseUuid(String(row.turn_id))),
          boundary_seq: BigInt(row.boundary_seq as bigint),
          contexts: contextsSerde.decode(Buffer.from(String(row.contexts_json))),
        };
      } catch {
        throw new E('Invalid');
      }
      validate({ outcome: 'continue', additional_contexts: batch.contexts });
      if (batch.boundary_seq > history.seq())
        throw new E('Invalid');
      if (history.turn(batch.turn_id) !== undefined)
        result.push(batch);
    }
    return result;
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}
