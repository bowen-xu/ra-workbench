// Original canonical/legacy/tool_results.rs, c54f796: bounded completed facts selected by captured identities.
import { ModelError, historyToolCallId } from '@research-assistant/agent-core/model';
import { decodeAgentEvent, MAX_NATIVE_ITEM_BYTES } from '@research-assistant/agent-core/protocol';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../../../storage/connection.mts';
import type { ResponsesStateScope } from '../../../responses-state.mts';
import type { CapturedResponsesInput } from '../../../../model/responses-metadata.mts';

interface Draft {
  readonly pair: string;
  readonly error: boolean | null;
  text: string;
  complete: boolean;
}

export async function read(db: Connection, scope: ResponsesStateScope, captured: CapturedResponsesInput, after: bigint, through: bigint): Promise<Map<string, readonly [string, boolean]>> {
  if (captured.history === null)
    throw new ModelError('InvalidRequest');
  if (after > 0x7fffffffffffffffn || through > 0x7fffffffffffffffn) {
    throw new ModelError('InvalidRequest');
  }
  const selected = new Set(captured.items.map(item => item.item_id));
  const output = new Map<string, readonly [string, boolean]>();
  for (const turn of captured.history.turns) {
    const calls = new Map<string, {
      id: string;
      complete: boolean;
    }>();
    const callItems = new Map<string, string>();
    const drafts = new Map<string, Draft>();
    const pending = new Set<string>();
    let rows;
    try {
      rows = await db.all("select payload_json from agent_items where conversation_id=?1 and ordinal>=?2 and ordinal<?3 and json_extract(payload_json,'$.payload.turnId')=?4 and json_extract(payload_json,'$.payload.type') in ('itemStarted','itemAccepted','textDelta','itemCompleted','toolReceiptPending','toolReceiptConfirmed') order by ordinal", [scope.conversation_id, after, through, turn.turnId]);
    } catch {
      throw new ModelError('Unavailable');
    }
    for (const row of rows) {
      let event;
      try {
        event = decodeAgentEvent(String(row.payload_json));
      } catch {
        throw new ModelError('InvalidStream');
      }
      const payload = event.payload();
      if (payload.type === 'itemStarted' && payload.kind.type === 'toolCall' && selected.has(payload.itemId)) {
        if (calls.has(payload.kind.callId) || callItems.has(payload.itemId)) {
          throw new ModelError('InvalidStream');
        }
        calls.set(payload.kind.callId, { id: historyToolCallId(payload.itemId), complete: false });
        callItems.set(payload.itemId, payload.kind.callId);
      } else if (payload.type === 'itemAccepted' && payload.kind.type === 'toolCall' && selected.has(payload.itemId)) {
        const stable = historyToolCallId(payload.itemId);
        const old = calls.get(payload.kind.callId);
        if (old !== undefined) {
          if (old.id !== stable || old.complete)
            throw new ModelError('InvalidStream');
          old.complete = true;
        } else {
          calls.set(payload.kind.callId, { id: stable, complete: true });
        }
        callItems.set(payload.itemId, payload.kind.callId);
      } else if (payload.type === 'itemStarted' && payload.kind.type === 'toolResult' && calls.has(payload.kind.callId)) {
        if (drafts.has(payload.itemId))
          throw new ModelError('InvalidStream');
        drafts.set(payload.itemId, {
          pair: payload.kind.callId,
          error: payload.kind.isError,
          text: '',
          complete: false,
        });
      } else if (payload.type === 'textDelta') {
        const draft = drafts.get(payload.itemId);
        if (draft !== undefined) {
          if (draft.complete || utf8Length(draft.text) + utf8Length(payload.text) > BigInt(MAX_NATIVE_ITEM_BYTES)) {
            throw new ModelError('BudgetExceeded');
          }
          draft.text += payload.text;
        }
      } else if (payload.type === 'itemCompleted') {
        const draft = drafts.get(payload.itemId);
        if (draft !== undefined)
          draft.complete = true;
        const pair = callItems.get(payload.itemId);
        const call = pair === undefined ? undefined : calls.get(pair);
        if (call !== undefined)
          call.complete = true;
      } else if (payload.type === 'toolReceiptPending') {
        pending.add(payload.callId);
      } else if (payload.type === 'toolReceiptConfirmed')
        pending.delete(payload.callId);
    }
    for (const draft of drafts.values()) {
      if (!draft.complete || pending.has(draft.pair))
        continue;
      const call = calls.get(draft.pair);
      if (call?.complete && draft.error !== null) {
        if (output.has(call.id))
          throw new ModelError('InvalidStream');
        output.set(call.id, [draft.text, draft.error]);
      }
    }
  }
  return output;
}
