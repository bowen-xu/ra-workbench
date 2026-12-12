// Original responses_state/history.rs, c54f796: legacy fixture reconstruction follows journal order, never clocks.
import { ModelError, historyToolCallId } from '@research-assistant/agent-core/model';
import { ConversationProjection, decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../storage/connection.mts';
import type { ResponsesStateScope } from '../responses-state.mts';
import { ResponsesContinuation } from '../../model/responses-continuation.mts';
import { readActive } from '../context-windows.mts';

export async function initialState(db: Connection, scope: ResponsesStateScope, maxBytes: number, activeWindow: string | null): Promise<ResponsesContinuation> {
  const history = await priorHistory(db, scope, maxBytes);
  for (const previousId of [...history.turnOrder()].reverse()) {
    const previous = history.turn(previousId);
    if (previous === undefined)
      throw new ModelError('InvalidStream');
    let inherited;
    try {
      inherited = (await db.get('select exists(select 1 from agent_fork_turn_sources f join agent_submissions s on s.conversation_id=f.source_conversation_id and s.turn_id=f.turn_id and s.context_snapshot_id=f.context_snapshot_id where f.conversation_id=?1 and f.turn_id=?2 and f.context_snapshot_id=?3 and f.source_conversation_id<>f.conversation_id and s.schema_version=1 and not exists(select 1 from agent_submissions owned where owned.conversation_id=f.conversation_id and owned.turn_id=f.turn_id)) as inherited', [scope.conversation_id, previousId, previous.contextSnapshotId]))?.inherited;
    } catch {
      throw new ModelError('Unavailable');
    }
    if (inherited)
      continue;
    if (!ownedValueEqual(previous.model, scope.model)) {
      return new ResponsesContinuation(scope.turn_id, scope.model, BigInt(maxBytes));
    }
    let boundWindow, saved;
    try {
      boundWindow = (await db.get('select window_id from agent_responses_window_bindings where turn_id=?1', [previousId]))?.window_id ?? null;
    } catch {
      throw new ModelError('Unavailable');
    }
    if (boundWindow !== activeWindow)
      continue;
    try {
      saved = await db.get('select p.schema_version,p.checkpoint_json from agent_responses_checkpoints p join agent_submissions s on s.turn_id=p.turn_id where s.conversation_id=?1 and s.turn_id=?2 and s.context_snapshot_id=?3', [scope.conversation_id, previousId, previous.contextSnapshotId]);
    } catch {
      throw new ModelError('Unavailable');
    }
    if (previous.outcome !== 'completed') {
      if (previous.outcome === null || [...previous.items.values()].some(item => !item.completed && !['assistantMessage', 'contextCompaction'].includes(item.kind.type))) {
        throw new ModelError('InvalidRequest');
      }
      continue;
    }
    let state: ResponsesContinuation | null = null;
    if (saved !== undefined) {
      if (![1, 2, 3].includes(Number(saved.schema_version))) {
        throw new ModelError('InvalidStream');
      }
      state = ResponsesContinuation.restore(previousId, scope.model, BigInt(maxBytes), String(saved.checkpoint_json));
    }
    const savedId = state?.savedRequestId() ?? null;
    if (state === null || savedId === null)
      throw new ModelError('InvalidRequest');
    const position = previous.attemptOrder.indexOf(savedId);
    if (position === -1)
      throw new ModelError('InvalidStream');
    if (previous.attempts.get(savedId)?.outcome !== 'completed' || previous.attemptOrder.slice(position + 1).some(id => {
      const attempt = previous.attempts.get(id);
      return attempt === undefined || attempt.responseId !== null;
    })) {
      throw new ModelError('InvalidRequest');
    }
    let replayHistory = history.clone();
    if (activeWindow !== null) {
      let checkpoint;
      try {
        checkpoint = await readActive(db, scope.conversation_id);
      } catch {
        throw new ModelError('InvalidStream');
      }
      if (checkpoint === null || checkpoint.window_id !== activeWindow) {
        throw new ModelError('InvalidStream');
      }
      try {
        replayHistory = history.contextTail(checkpoint.source_watermark);
      } catch {
        throw new ModelError('InvalidStream');
      }
    }
    const aliases = new Map<string, string>();
    const originalCalls = new Map<string, string>();
    const replay = replayHistory.turn(previousId);
    for (const [itemId, item] of replay?.items ?? []) {
      if (item.kind.type === 'toolCall') {
        const original = item.kind.providerCallId;
        if (original === null || !item.completed || aliases.has(original)) {
          throw new ModelError('InvalidStream');
        }
        aliases.set(original, historyToolCallId(itemId));
        originalCalls.set(item.kind.callId, original);
      }
    }
    const results: JsonValue[] = [];
    for (const itemId of replay?.itemOrder ?? []) {
      const item = replay?.items.get(itemId);
      if (item === undefined)
        throw new ModelError('InvalidStream');
      if (item.kind.type === 'toolResult') {
        if (!item.completed)
          throw new ModelError('InvalidRequest');
        const id = originalCalls.get(item.kind.callId);
        if (id === undefined)
          throw new ModelError('InvalidStream');
        if (item.kind.isError === null)
          throw new ModelError('InvalidRequest');
        const output = item.kind.isError ? new TextDecoder().decode(encodeCanonicalJsonValue({ is_error: true, content: item.text })) : item.text;
        results.push({
          type: 'function_call_output',
          call_id: id,
          output,
        });
      }
    }
    return state.withDurableToolResults(results).inheritForTurn(scope.turn_id, aliases);
  }
  return new ResponsesContinuation(scope.turn_id, scope.model, BigInt(maxBytes));
}

async function priorHistory(db: Connection, scope: ResponsesStateScope, maxBytes: number): Promise<ConversationProjection> {
  const projection = new ConversationProjection(scope.conversation_id as ConversationId);
  let rows;
  try {
    rows = await db.all('select ordinal,schema_version,payload_json from agent_items where conversation_id=?1 order by ordinal', [scope.conversation_id]);
  } catch {
    throw new ModelError('Unavailable');
  }
  let bytes = 0n;
  for (const row of rows) {
    bytes += utf8Length(String(row.payload_json));
    if (bytes > BigInt(maxBytes))
      throw new ModelError('BudgetExceeded');
    let event;
    try {
      event = decodeAgentEvent(String(row.payload_json));
    } catch {
      throw new ModelError('InvalidStream');
    }
    const ordinal = BigInt(row.ordinal as bigint);
    if (Number(row.schema_version) !== 1 || ordinal !== projection.seq() || event.seq() !== ordinal + 1n) {
      throw new ModelError('InvalidStream');
    }
    const payload = event.payload();
    if (payload.type === 'turnStarted' && payload.turnId === scope.turn_id) {
      if (projection.activeTurn() !== null || event.conversationId() !== scope.conversation_id || payload.contextSnapshotId !== scope.context_snapshot_id || !ownedValueEqual(payload.model, scope.model)) {
        throw new ModelError('InvalidStream');
      }
      return projection;
    }
    try {
      projection.apply(event);
    } catch {
      throw new ModelError('InvalidStream');
    }
  }
  throw new ModelError('InvalidRequest');
}
