import { integer as sqlInteger } from '../../storage/sql-values.mts';
import { isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
// Original repository.rs: immutable journal pairing and exact durable delivery evidence.
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { decodeAgentEvent, ConversationProjection, type AgentEvent } from '@research-assistant/agent-core/protocol';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../storage/connection.mts';
import { Scope, Error as CommandError } from '../workspace-commands.mts';
import type { Request, Page, Entry, Acknowledge } from '../workspace-delivery-commands.mts';
import { NAME } from '../workspace-delivery-tool.mts';
import * as changeSets from '../repository/change-sets.mts';
import * as applications from '../repository/proposal-applications.mts';
import { latestBinding } from './terminal.mts';
import type { ConfirmedWorkspace } from '../repository/execution-workspaces.mts';

export { latestBinding, latestForScope } from './terminal.mts';
export { runningProofWith } from './repository/running.mts';

export function storage(): CommandError {
  return new CommandError('Unavailable');
}

export async function sql<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch {
    throw storage();
  }
}

export function id(value: string): string {
  try {
    const parsed = stringifyUuid(parseUuid(value));
    if (parsed === '00000000-0000-0000-0000-000000000000' || parsed !== value) {
      throw new Error();
    }
    return parsed;
  } catch {
    throw new CommandError('Conflict');
  }
}

function object(value: JsonValue): Record<string, JsonValue> {
  return isJsonObject(value) ? value : {};
}

export function event(raw: string, scope: Scope): AgentEvent {
  let json, parsed;
  try {
    json = object(decodeJsonValue(Buffer.from(raw)));
    if (json.requestId !== scope.requestId)
      throw new Error();
    parsed = decodeAgentEvent(raw);
  } catch {
    throw new CommandError('Conflict');
  }
  if (parsed.conversationId() !== scope.conversationId) {
    throw new CommandError('Conflict');
  }
  return parsed;
}

export async function list(db: Connection, request: Request, confirmed: ConfirmedWorkspace): Promise<Page> {
  const rows = await sql(() => db.all(SQL[0], [request.resourceId, request.after, request.limit + 1]));
  const items: Entry[] = [];
  for (const row of rows) {
    const ordinal = sqlInteger(row.id);
    if (ordinal === 0n || ordinal > 9007199254740991n) {
      throw new CommandError('Conflict');
    }
    const entry: Entry = {
      id: ordinal,
      scope: new Scope(id(String(row.conversation_id)), id(String(row.request_id)), request.resourceId, id(String(row.context_snapshot_id))),
      turnId: id(String(row.turn_id)),
    };
    await admitted(db, { scope: entry.scope, turnId: entry.turnId }, confirmed);
    items.push(entry);
  }
  const more = items.length > request.limit;
  items.length = Math.min(items.length, request.limit);
  return {
    schemaVersion: 1,
    resourceId: request.resourceId,
    items,
    nextCursor: more ? items.at(-1)?.id ?? null : null,
  };
}

export async function admitted(db: Connection, request: Acknowledge, confirmed: ConfirmedWorkspace): Promise<void> {
  const scope = request.scope;
  if (confirmed.resource !== scope.resourceId)
    throw new CommandError('Denied');
  const valid = await sql(() => db.get(SQL[1], [
    scope.conversationId,
    scope.requestId,
    scope.resourceId,
    scope.contextSnapshotId,
    request.turnId,
  ]));
  if (!Boolean(Object.values(valid!)[0]))
    throw new CommandError('Denied');
  const row = await sql(() => db.get(SQL[2], [scope.conversationId, request.turnId]));
  if (row === undefined)
    throw new CommandError('Denied');
  const payload = event(String(row.payload_json), scope).payload();
  if (payload.type !== 'turnStarted' || payload.turnId !== request.turnId || payload.contextSnapshotId !== scope.contextSnapshotId) {
    throw new CommandError('Conflict');
  }
}

export async function bindRunningCall(db: Connection, request: Acknowledge, deliveryId: string, providerCallId: string): Promise<void> {
  const scope = request.scope;
  const rows = await sql(() => db.all(SQL[3], [scope.conversationId, scope.requestId, request.turnId, providerCallId]));
  if (rows.length !== 1)
    throw new CommandError('Conflict');
  const accepted = event(String(rows[0]!.payload_json), scope).payload();
  if (accepted.type !== 'itemAccepted' || accepted.kind.type !== 'toolCall' || accepted.kind.providerCallId === null || accepted.kind.namespace !== null) {
    throw new CommandError('Conflict');
  }
  const kind = accepted.kind;
  if (accepted.turnId !== request.turnId || kind.name !== NAME || kind.providerCallId !== providerCallId || [accepted.itemId, kind.callId].includes('00000000-0000-0000-0000-000000000000')) {
    throw new CommandError('Conflict');
  }
  const inserted = await sql(() => db.run(SQL[4], [deliveryId, accepted.itemId, kind.callId]));
  if (BigInt(inserted.changes) === 0n) {
    const matches = await sql(() => db.get(SQL[5], [deliveryId, accepted.itemId, kind.callId]));
    if (!Boolean(Object.values(matches!)[0]))
      throw new CommandError('Conflict');
  }
}

export async function confirmResult(db: Connection, record: SubmissionRecord, providerCallId: string): Promise<void> {
  if (providerCallId === '')
    throw new CommandError('InvalidInput');
  const projection = new ConversationProjection(record.conversation_id as ConversationId);
  const rows = await sql(() => db.all(SQL[6], [record.conversation_id]));
  for (const row of rows) {
    const ordinal = sqlInteger(row.ordinal);
    let parsed;
    try {
      parsed = decodeAgentEvent(String(row.payload_json));
    } catch {
      throw new CommandError('Conflict');
    }
    if (Number(row.schema_version) !== 1 || ordinal !== projection.seq() || parsed.seq() !== ordinal + 1n) {
      throw new CommandError('Conflict');
    }
    try {
      projection.apply(parsed);
    } catch {
      throw new CommandError('Conflict');
    }
  }
  if (projection.activeTurn() !== record.turn_id) {
    throw new CommandError('Denied');
  }
  const turn = projection.turn(record.turn_id);
  if (turn === undefined || turn.contextSnapshotId !== record.context_snapshot_id) {
    throw new CommandError('Conflict');
  }
  const calls = [...turn.items].filter(([, item]) => item.kind.type === 'toolCall' && item.accepted && item.kind.name === NAME && item.kind.providerCallId === providerCallId && item.kind.namespace === null);
  if (calls.length !== 1)
    throw new CommandError('Conflict');
  const [itemId, call] = calls[0]!;
  if (call.kind.type !== 'toolCall')
    throw new CommandError('Conflict');
  const callId = call.kind.callId;
  if (!turn.pendingToolReceipts.has(callId))
    throw new CommandError('Conflict');
  const saved = await sql(() => db.get(SQL[7], [
    record.conversation_id,
    record.request_id,
    record.turn_id,
    record.context_snapshot_id,
    itemId,
    callId,
  ]));
  if (saved === undefined)
    throw new CommandError('Conflict');
  const delivery = id(String(saved.delivery_id));
  let proof;
  try {
    proof = object(decodeJsonValue(Buffer.from(String(saved.proof_json))));
  } catch {
    throw new CommandError('Conflict');
  }
  const status = proof.schemaVersion === 1n ? ({
    applied: 'complete',
    rejected: 'rejected',
    empty: 'unchanged',
  } as const)[proof.kind as 'applied' | 'rejected' | 'empty'] : undefined;
  if (status === undefined)
    throw new CommandError('Conflict');
  const results = [...turn.items].filter(([, item]) => item.kind.type === 'toolResult' && item.kind.callId === callId);
  if (results.length !== 1)
    throw new CommandError('Conflict');
  const [resultId, result] = results[0]!;
  if (!result.completed || result.kind.type !== 'toolResult' || result.kind.isError !== false) {
    throw new CommandError('Conflict');
  }
  const wrong = await sql(() => db.get(SQL[8], [record.conversation_id, record.turn_id, itemId, resultId, callId, record.request_id]));
  if (Boolean(Object.values(wrong!)[0]))
    throw new CommandError('Conflict');
  let body;
  try {
    body = object(decodeJsonValue(Buffer.from(result.text)));
  } catch {
    throw new CommandError('Conflict');
  }
  if (body.status !== status || body.requestId !== record.request_id) {
    throw new CommandError('Conflict');
  }
  const inserted = await sql(() => db.run(SQL[9], [delivery, resultId]));
  if (BigInt(inserted.changes) === 0n) {
    const matches = await sql(() => db.get(SQL[10], [delivery, resultId]));
    if (!Boolean(Object.values(matches!)[0]))
      throw new CommandError('Conflict');
  }
}

export async function settlementProven(db: Connection, request: Acknowledge, confirmed: ConfirmedWorkspace): Promise<boolean> {
  await admitted(db, request, confirmed);
  const scope = request.scope;
  const row = await sql(() => db.get(SQL[11], [scope.conversationId, request.turnId]));
  if (row === undefined)
    throw new CommandError('Denied');
  const payload = event(String(row.payload_json), scope).payload();
  if (payload.type !== 'turnFinished' || payload.turnId !== request.turnId) {
    throw new CommandError('Conflict');
  }
  if (payload.outcome !== 'completed')
    return true;
  const binding = await latestBinding(db, request);
  const found = await sql(() => db.get(SQL[12], [
    scope.conversationId,
    scope.requestId,
    scope.resourceId,
    scope.contextSnapshotId,
    request.turnId,
    binding.leaseId,
    binding.manifestHash,
  ]));
  if (found === undefined)
    return false;
  const proposal = id(String(found.id));
  let frozen;
  try {
    frozen = await changeSets.readIn(db, scope.conversationId, scope.resourceId, proposal, confirmed);
  } catch {
    throw new CommandError('Conflict');
  }
  if (['rejected', 'undone'].includes(frozen.status))
    return true;
  let application;
  try {
    application = await applications.findIn(db, scope.conversationId, scope.resourceId, proposal, confirmed);
  } catch {
    throw new CommandError('Conflict');
  }
  if (application?.status === 'applied')
    return true;
  throw new CommandError('RecoveryRequired');
}

export async function acknowledge(db: Connection, request: Acknowledge, emptyCopyVerified: boolean, confirmed: ConfirmedWorkspace): Promise<void> {
  if (!await settlementProven(db, request, confirmed) && !emptyCopyVerified) {
    throw new CommandError('Denied');
  }
  await sql(() => db.run(SQL[13], [request.scope.conversationId, request.scope.requestId, request.scope.resourceId]));
}
const SQL = [
  "select d.id,w.conversation_id,w.request_id,w.context_snapshot_id,w.turn_id\n         from agent_workspace_file_deliveries d\n         join agent_execution_workspaces w on w.conversation_id=d.conversation_id and w.request_id=d.request_id and w.resource_id=d.resource_id\n         join agent_submissions s on s.conversation_id=w.conversation_id and s.request_id=w.request_id and s.turn_id=w.turn_id and s.context_snapshot_id=w.context_snapshot_id\n         join agent_conversations c on c.id=w.conversation_id and c.archived=0\n         where d.resource_id=?1 and d.settled=0 and d.id>coalesce(?2,0)\n         and exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind not in ('note','readingNote') and b.resource_id=d.resource_id)\n         and exists(select 1 from agent_items i where i.conversation_id=w.conversation_id and json_extract(i.payload_json,'$.payload.type')='turnStarted' and json_extract(i.payload_json,'$.payload.turnId')=w.turn_id and json_extract(i.payload_json,'$.payload.contextSnapshotId')=w.context_snapshot_id and json_extract(i.payload_json,'$.requestId')=w.request_id)\n         order by d.id limit ?3",
  "select exists(select 1 from agent_workspace_file_deliveries d join agent_execution_workspaces w on w.conversation_id=d.conversation_id and w.request_id=d.request_id join agent_conversation_bindings b on b.conversation_id=w.conversation_id where d.conversation_id=?1 and d.request_id=?2 and d.resource_id=?3 and w.resource_id=?3 and w.context_snapshot_id=?4 and w.turn_id=?5 and b.resource_kind not in ('note','readingNote') and b.resource_id=?3)",
  "select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='turnStarted' and json_extract(payload_json,'$.payload.turnId')=?2",
  "select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.requestId')=?2 and json_extract(payload_json,'$.payload.turnId')=?3 and json_extract(payload_json,'$.payload.type')='itemAccepted' and json_extract(payload_json,'$.payload.kind.type')='toolCall' and json_extract(payload_json,'$.payload.kind.providerCallId')=?4 order by ordinal limit 2",
  "insert into agent_workspace_delivery_tool_calls(delivery_id,item_id,call_id) values(?1,?2,?3) on conflict do nothing",
  "select exists(select 1 from agent_workspace_delivery_tool_calls where delivery_id=?1 and item_id=?2 and call_id=?3)",
  "select ordinal,schema_version,payload_json from agent_items where conversation_id=?1 order by ordinal",
  "select p.delivery_id,p.proof_json from agent_workspace_delivery_proofs p join agent_workspace_delivery_tool_calls c on c.delivery_id=p.delivery_id where p.conversation_id=?1 and p.request_id=?2 and p.turn_id=?3 and p.context_snapshot_id=?4 and c.item_id=?5 and c.call_id=?6",
  "select exists(select 1 from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 and (json_extract(payload_json,'$.payload.itemId') in (?3,?4) or (json_extract(payload_json,'$.payload.type')='toolReceiptPending' and json_extract(payload_json,'$.payload.callId')=?5)) and coalesce(json_extract(payload_json,'$.requestId'),'') != ?6)",
  "insert into agent_workspace_delivery_results(delivery_id,result_item_id) values(?1,?2) on conflict do nothing",
  "select exists(select 1 from agent_workspace_delivery_results where delivery_id=?1 and result_item_id=?2)",
  "select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='turnFinished' and json_extract(payload_json,'$.payload.turnId')=?2",
  "select id from agent_change_sets where conversation_id=?1 and request_id=?2 and resource_id=?3 and context_snapshot_id=?4 and turn_id=?5 and lease_id=?6 and manifest_hash=?7 order by created_at desc,id desc limit 1",
  "update agent_workspace_file_deliveries set settled=1 where conversation_id=?1 and request_id=?2 and resource_id=?3",
] as const;
