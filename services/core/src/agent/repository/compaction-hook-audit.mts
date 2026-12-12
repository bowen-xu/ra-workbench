// Original repository/compaction_hook_audit.rs, c54f796: lifecycle evidence, never executable hook output.
import { ModelIdentitySerde } from '@research-assistant/agent-core/protocol';
import type { compaction_hooks } from '@research-assistant/agent-core/context';
import { isNilUuid, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import { readProjection } from './context-windows.mts';

export * as context from './compaction-hook-audit/context.mts';
export * as handlers from './compaction-hook-audit/handlers.mts';

export async function record(db: Connection, request: compaction_hooks.CompactionHookRequest, notification: compaction_hooks.CompactionHookNotification, recordedAtMs: bigint): Promise<void> {
  if ([request.operation_id, request.conversation_id, request.turn_id].some(isNilUuid) || rustTrim(request.model.providerId) === '' || rustTrim(request.model.modelId) === '') {
    throw new Error('InvalidQuery');
  }
  let model;
  try {
    model = new TextDecoder().decode(ModelIdentitySerde.encode(request.model));
  } catch {
    throw new Error('InvalidQuery');
  }
  if (utf8Length(model) > 16384n)
    throw new Error('InvalidQuery');
  let history;
  try {
    history = await readProjection(db, request.conversation_id);
  } catch {
    throw new Error('InvalidQuery');
  }
  const row = await db.get('select durable_count,archived from agent_conversations where id=?1', [request.conversation_id]);
  if (row === undefined || row.archived || history.activeTurn() !== request.turn_id || history.seq() !== BigInt(row.durable_count as bigint)) {
    throw new Error('InvalidQuery');
  }
  const state = notification.kind === 'started' ? 'started' : 'completed';
  const outcome = notification.kind === 'completed' ? notification.outcome : null;
  await db.run('insert into agent_compaction_hook_audit(conversation_id,operation_id,turn_id,stage,phase,model_json,notification,outcome,recorded_at_ms) values(?1,?2,?3,?4,?5,?6,?7,?8,?9)', [
    request.conversation_id,
    request.operation_id,
    request.turn_id,
    ({
      preCompact: 'pre_compact',
      postCompact: 'post_compact',
      sessionStartCompact: 'session_start_compact',
    } as const)[request.stage],
    request.phase,
    model,
    state,
    outcome,
    recordedAtMs,
  ]);
}
