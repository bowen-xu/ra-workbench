// Original responses_state/canonical/legacy.rs, c54f796: select legacy opaque material only through frozen item handles.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../../runtime/uuid.mts';
import { ModelError, historyToolCallId } from '@research-assistant/agent-core/model';
import { ModelIdentitySerde } from '@research-assistant/agent-core/protocol';
import { isJsonObject, isNilUuid, ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../../storage/connection.mts';
import type { ResponsesStateScope } from '../../responses-state.mts';
import type { NativeCompactionPolicy } from '../../../execution-profile.mts';
import type { CapturedResponsesInput } from '../../../model/responses-metadata.mts';
import { ResponsesContinuation } from '../../../model/responses-continuation.mts';
import { bindInstalled } from '../compaction.mts';
import * as toolResults from './legacy/tool-results.mts';

interface Fact {
  readonly seq: bigint;
  readonly kind: string;
  readonly attempt: string | null;
  readonly item: string | null;
  readonly provider_call: string | null;
}
export const object = (value: JsonValue | undefined): {
  [key: string]: JsonValue;
} => {
  if (value === undefined || !isJsonObject(value)) {
    throw new ModelError('InvalidStream');
  }
  return value;
};

export async function prepare(db: Connection, scope: ResponsesStateScope, maxBytes: number, account: string, input: readonly JsonValue[], captured: CapturedResponsesInput, activeWindow: string | null, policy: NativeCompactionPolicy | null): Promise<readonly JsonValue[] | null> {
  const history = captured.history;
  if (history === null)
    return null;
  let unmatched = false;
  for (const turn of [...history.turns].reverse()) {
    let source, saved;
    try {
      source = (await db.get('select source_conversation_id from agent_fork_turn_sources where conversation_id=?1 and turn_id=?2', [scope.conversation_id, turn.turnId]))?.source_conversation_id ?? scope.conversation_id;
      if (typeof source !== 'string')
        throw new ModelError('Unavailable');
      saved = await db.get('select p.schema_version,p.checkpoint_json,b.window_id from agent_responses_checkpoints p join agent_submissions s on s.turn_id=p.turn_id left join agent_responses_window_bindings b on b.turn_id=p.turn_id where s.conversation_id=?1 and p.turn_id=?2', [source, turn.turnId]);
    } catch {
      throw new ModelError('Unavailable');
    }
    if (saved === undefined)
      continue;
    if (source === scope.conversation_id && (saved.window_id ?? null) !== activeWindow) {
      continue;
    }
    if (![1, 2, 3].includes(Number(saved.schema_version))) {
      throw new ModelError('UnsupportedCapability');
    }
    const encoded = String(saved.checkpoint_json);
    if (utf8Length(encoded) > BigInt(maxBytes)) {
      throw new ModelError('BudgetExceeded');
    }
    let raw;
    try {
      raw = object(decodeJsonValue(Buffer.from(encoded)));
    } catch {
      throw new ModelError('InvalidStream');
    }
    if (raw.checkpoint === null || raw.checkpoint === undefined)
      continue;
    const request = object(raw.checkpoint).request_id;
    if (typeof request !== 'string')
      throw new ModelError('InvalidStream');
    if (history.throughSeq > 0x7fffffffffffffffn) {
      throw new ModelError('InvalidRequest');
    }
    let sourceSeq;
    try {
      sourceSeq = await db.get("select ordinal+1 as seq from agent_items where conversation_id=?1 and ordinal<?2 and json_extract(payload_json,'$.payload.type')='modelRequestStarted' and json_extract(payload_json,'$.payload.turnId')=?3 and json_extract(payload_json,'$.payload.attemptId')=?4 order by ordinal limit 1", [scope.conversation_id, history.throughSeq, turn.turnId, request]);
    } catch {
      throw new ModelError('Unavailable');
    }
    if (sourceSeq !== undefined && BigInt(sourceSeq.seq as bigint) <= history.afterSeq) {
      continue;
    }
    const rows = await facts(db, scope, turn.turnId, history.afterSeq, history.throughSeq);
    const start = rows.find(fact => fact.kind === 'modelRequestStarted' && fact.attempt === request)?.seq;
    if (start === undefined) {
      unmatched = true;
      continue;
    }
    const boundary = rows.find(fact => fact.seq > start && ((['modelRequestFinished', 'modelRequestFailed'].includes(fact.kind) && fact.attempt === request) || fact.kind === 'modelRequestStarted' || fact.kind === 'turnFinished'))?.seq ?? history.throughSeq;
    const admitted = new Set(rows.filter(fact => fact.seq <= boundary).flatMap(fact => fact.item === null ? [] : [fact.item]));
    let coveredEnd: bigint | null = null;
    for (const item of captured.items) {
      if (admitted.has(item.item_id)) {
        coveredEnd = coveredEnd === null || item.input_index + 1n > coveredEnd ? item.input_index + 1n : coveredEnd;
      }
    }
    for (const user of captured.users) {
      if (turn.userItemIds.includes(user.item_id) && admitted.has(user.item_id)) {
        coveredEnd = coveredEnd === null || user.input_index + 1n > coveredEnd ? user.input_index + 1n : coveredEnd;
      }
    }
    const covered = coveredEnd;
    if (covered === null || captured.items.some(item => item.native && item.input_index < covered)) {
      throw new ModelError('UnsupportedCapability');
    }
    let storedModel;
    try {
      storedModel = ModelIdentitySerde.decode(encodeCanonicalJsonValue(raw.model ?? null));
    } catch {
      throw new ModelError('InvalidStream');
    }
    if (!ownedValueEqual(storedModel, scope.model)) {
      throw new ModelError('UnsupportedCapability');
    }
    const state = ResponsesContinuation.restore(turn.turnId, scope.model, BigInt(maxBytes), encoded);
    await bindInstalled(state, db, scope, account, policy);
    const map = await aliases(db, scope, captured, history.afterSeq, history.throughSeq, input);
    const legacy = {
      input: structuredClone(input),
      authority_items: captured.authority_items,
      covered_end: covered,
    };
    try {
      return state.prepareCapturedLegacy(scope.turn_id, account, scope.model, legacy, map, new Map());
    } catch (cause) {
      if (!(cause instanceof ModelError) || !['InvalidStream', 'InvalidRequest'].includes(cause.code)) {
        throw cause;
      }
    }
    const results = await toolResults.read(db, scope, captured, history.afterSeq, history.throughSeq);
    const restored = ResponsesContinuation.restore(turn.turnId, scope.model, BigInt(maxBytes), encoded);
    await bindInstalled(restored, db, scope, account, policy);
    return restored.prepareCapturedLegacy(scope.turn_id, account, scope.model, legacy, map, results);
  }
  if (unmatched)
    throw new ModelError('UnsupportedCapability');
  return null;
}

async function facts(db: Connection, scope: ResponsesStateScope, turn: string, after: bigint, through: bigint): Promise<Fact[]> {
  if (after > 0x7fffffffffffffffn || through > 0x7fffffffffffffffn) {
    throw new ModelError('InvalidRequest');
  }
  let rows;
  try {
    rows = await db.all("select ordinal+1 as seq,json_extract(payload_json,'$.payload.type') as kind,json_extract(payload_json,'$.payload.attemptId') as attempt,json_extract(payload_json,'$.payload.itemId') as item,json_extract(payload_json,'$.payload.kind.providerCallId') as provider_call from agent_items where conversation_id=?1 and ordinal>=?2 and ordinal<?3 and json_extract(payload_json,'$.payload.turnId')=?4 and json_extract(payload_json,'$.payload.type') in ('modelRequestStarted','modelRequestFinished','modelRequestFailed','turnFinished','itemStarted','itemAccepted') order by ordinal", [scope.conversation_id, after, through, turn]);
  } catch {
    throw new ModelError('Unavailable');
  }
  return rows.map(row => {
    let item: string | null = null;
    if (row.item !== null) {
      try {
        item = stringifyUuid(parseUuid(String(row.item)));
      } catch {
        throw new ModelError('InvalidStream');
      }
    }
    return {
      seq: BigInt(row.seq as bigint),
      kind: String(row.kind),
      attempt: row.attempt === null ? null : String(row.attempt),
      item,
      provider_call: row.provider_call === null ? null : String(row.provider_call),
    };
  });
}

async function aliases(db: Connection, scope: ResponsesStateScope, captured: CapturedResponsesInput, after: bigint, through: bigint, input: readonly JsonValue[]): Promise<Map<string, string>> {
  if (captured.history === null)
    throw new ModelError('InvalidRequest');
  const ids = new Set(captured.items.map(item => item.item_id));
  const result = new Map<string, string>();
  for (const value of input) {
    if (isJsonObject(value) && value.type === 'function_call' && typeof value.call_id === 'string') {
      result.set(value.call_id, value.call_id);
    }
  }
  for (const turn of captured.history.turns) {
    for (const fact of await facts(db, scope, turn.turnId, after, through)) {
      if (fact.item !== null && ids.has(fact.item)) {
        const stable = historyToolCallId(fact.item);
        result.set(stable, stable);
        if (fact.provider_call !== null)
          result.set(fact.provider_call, stable);
      }
    }
  }
  return result;
}
