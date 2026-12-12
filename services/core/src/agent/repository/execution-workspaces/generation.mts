import { text as sqlText } from '../../../storage/sql-values.mts';
// Original execution_workspaces/generation.rs, c54f796: durable successor intent, never an execution grant.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { WorkspaceManifestSerde, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import { isNilUuid, ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, encoded, eligible, visible, type Binding, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { workspaceEnvironmentResourceId } from '../../workspace-scope.mts';
import * as discard from './discard.mts';
import * as submissions from '../submissions.mts';

async function storage<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}
const valid = (generation: number, predecessor: string): void => {
  if (generation === 0 || generation > 2147483647 || isNilUuid(predecessor)) {
    throw new E('Conflict');
  }
};

export async function confirmedPredecessor(db: Connection, previous: Binding, nextGeneration: number, nextLease: string, scope: ConfirmedWorkspace): Promise<string> {
  if (isNilUuid(nextLease) || nextLease === previous.lease_id)
    throw new E('Conflict');
  return storage(async () => {
    const rows = await db.all('select p.delivery_id from agent_workspace_delivery_proofs p join agent_workspace_delivery_tool_calls c on c.delivery_id=p.delivery_id join agent_workspace_delivery_results r on r.delivery_id=p.delivery_id where p.conversation_id=?1 and p.request_id=?2 and p.turn_id=?3 and p.context_snapshot_id=?4 and p.resource_id=?5 and p.lease_id=?6 and p.manifest_hash=?7 limit 2', [
      previous.conversation_id,
      previous.request_id,
      previous.turn_id,
      previous.context_snapshot_id,
      previous.resource_id,
      sqlText(previous.lease_id),
      sqlText(previous.manifest_hash),
    ]);
    const row = rows[0];
    if (row === undefined)
      throw new E('Denied');
    if (rows.length > 1)
      throw new E('Conflict');
    let predecessor;
    try {
      predecessor = stringifyUuid(parseUuid(String(row.delivery_id)));
    } catch {
      throw new E('Conflict');
    }
    await validatePredecessor(db, { ...previous, lease_id: nextLease }, nextGeneration, predecessor, scope);
    return predecessor;
  });
}

export async function prepareIn(db: Connection, requestId: string, resourceId: string, generation: number, predecessor: string, manifest: WorkspaceManifest, scope: ConfirmedWorkspace): Promise<Binding> {
  valid(generation, predecessor);
  await discard.ensurePreparationAllowed(db, manifest.identity.conversation_id, requestId);
  let record;
  try {
    record = await submissions.read(db, manifest.identity.conversation_id, requestId);
  } catch {
    throw new E('Storage');
  }
  if (record === null)
    throw new E('Conflict');
  const [hash, json] = encoded(manifest);
  const binding: Binding = {
    conversation_id: record.conversation_id,
    request_id: requestId,
    turn_id: record.turn_id,
    context_snapshot_id: record.context_snapshot_id,
    resource_id: resourceId,
    lease_id: manifest.identity.lease_id,
    manifest_hash: hash,
  };
  if (manifest.identity.turn_id !== record.turn_id || workspaceEnvironmentResourceId(manifest.identity.environment_id) !== resourceId || manifest.files.some(file => file.source.resource_id !== `${resourceId}/${file.file.path}`)) {
    throw new E('Conflict');
  }
  await validatePredecessor(db, binding, generation, predecessor, scope);
  return storage(async () => {
    const params = [
      binding.conversation_id,
      requestId,
      generation,
      binding.turn_id,
      binding.context_snapshot_id,
      resourceId,
      binding.lease_id,
      hash,
      json,
      predecessor,
    ];
    const inserted = await db.run('insert into agent_workspace_generations(conversation_id,request_id,generation,turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,manifest_json,predecessor_delivery_id) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) on conflict do nothing', params);
    if (BigInt(inserted.changes) === 0n && !(await db.get("select exists(select 1 from agent_workspace_generations where conversation_id=?1 and request_id=?2 and generation=?3 and turn_id=?4 and context_snapshot_id=?5 and resource_id=?6 and lease_id=?7 and manifest_hash=?8 and manifest_json=?9 and predecessor_delivery_id=?10 and state='preparing') as present", params))?.present) {
      throw new E('Conflict');
    }
    return binding;
  });
}

async function validatePredecessor(db: Connection, binding: Binding, generation: number, predecessor: string, scope: ConfirmedWorkspace): Promise<void> {
  valid(generation, predecessor);
  await discard.ensurePreparationAllowed(db, binding.conversation_id, binding.request_id);
  await eligible(db, binding, scope);
  await validatePreviousDelivery(db, binding, generation, predecessor);
}

async function validatePreviousDelivery(db: Connection, b: Binding, generation: number, predecessor: string): Promise<void> {
  valid(generation, predecessor);
  await storage(async () => {
    const previous = generation === 1 ? await db.get('select lease_id,state,manifest_hash from agent_execution_workspaces where conversation_id=?1 and request_id=?2 and turn_id=?3 and context_snapshot_id=?4 and resource_id=?5', [b.conversation_id, b.request_id, b.turn_id, b.context_snapshot_id, b.resource_id]) : await db.get('select lease_id,state,manifest_hash from agent_workspace_generations where conversation_id=?1 and request_id=?2 and generation=?3 and turn_id=?4 and context_snapshot_id=?5 and resource_id=?6', [
      b.conversation_id,
      b.request_id,
      generation - 1,
      b.turn_id,
      b.context_snapshot_id,
      b.resource_id,
    ]);
    if (previous === undefined)
      throw new E('Conflict');
    if (previous.state !== 'revoked' || previous.lease_id === b.lease_id) {
      throw new E('Denied');
    }
    const call = await db.get('select c.call_id from agent_workspace_delivery_proofs p join agent_workspace_delivery_tool_calls c on c.delivery_id=p.delivery_id join agent_workspace_delivery_results r on r.delivery_id=p.delivery_id where p.delivery_id=?1 and p.conversation_id=?2 and p.request_id=?3 and p.turn_id=?4 and p.context_snapshot_id=?5 and p.resource_id=?6 and p.lease_id=?7 and p.manifest_hash=?8', [
      predecessor,
      b.conversation_id,
      b.request_id,
      b.turn_id,
      b.context_snapshot_id,
      b.resource_id,
      sqlText(previous.lease_id),
      sqlText(previous.manifest_hash),
    ]);
    if (call === undefined)
      throw new E('Denied');
    const raw = await db.get("select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.requestId')=?2 and json_extract(payload_json,'$.payload.type')='toolReceiptConfirmed' and json_extract(payload_json,'$.payload.turnId')=?3 and json_extract(payload_json,'$.payload.callId')=?4", [b.conversation_id, b.request_id, b.turn_id, sqlText(call.call_id)]);
    if (raw === undefined)
      throw new E('Denied');
    let event;
    try {
      event = decodeAgentEvent(String(raw.payload_json));
    } catch {
      throw new E('Conflict');
    }
    const payload = event.payload();
    if (event.conversationId() !== b.conversation_id || event.requestId() !== b.request_id || payload.type !== 'toolReceiptConfirmed' || payload.turnId !== b.turn_id || payload.callId !== call.call_id) {
      throw new E('Conflict');
    }
  });
}

export async function readForReview(db: Connection, b: Binding, scope: ConfirmedWorkspace): Promise<WorkspaceManifest> {
  await discard.ensurePreparationAllowed(db, b.conversation_id, b.request_id);
  await visible(db, b, scope);
  return storage(async () => {
    const row = await db.get('select generation,predecessor_delivery_id,state from agent_workspace_generations where conversation_id=?1 and request_id=?2 and turn_id=?3 and context_snapshot_id=?4 and resource_id=?5 and lease_id=?6 and manifest_hash=?7', [
      b.conversation_id,
      b.request_id,
      b.turn_id,
      b.context_snapshot_id,
      b.resource_id,
      b.lease_id,
      b.manifest_hash,
    ]);
    if (row === undefined)
      throw new E('Conflict');
    if (row.state !== 'approved' && row.state !== 'revoked')
      throw new E('Denied');
    let predecessor;
    try {
      predecessor = stringifyUuid(parseUuid(String(row.predecessor_delivery_id)));
    } catch {
      throw new E('Conflict');
    }
    const generation = Number(row.generation);
    await validatePreviousDelivery(db, b, generation, predecessor);
    const [saved, manifest] = await readState(db, b.conversation_id, b.request_id, generation, predecessor, b.lease_id, String(row.state));
    if (!ownedValueEqual(saved, b) || workspaceEnvironmentResourceId(manifest.identity.environment_id) !== b.resource_id || manifest.files.some(file => file.source.resource_id !== `${b.resource_id}/${file.file.path}`)) {
      throw new E('Conflict');
    }
    return manifest;
  });
}

export async function finishIn(db: Connection, generation: number, predecessor: string, b: Binding, scope: ConfirmedWorkspace): Promise<void> {
  await validatePredecessor(db, b, generation, predecessor, scope);
  const result = await storage(() => db.run("update agent_workspace_generations set state='prepared' where conversation_id=?1 and request_id=?2 and generation=?3 and turn_id=?4 and context_snapshot_id=?5 and resource_id=?6 and lease_id=?7 and manifest_hash=?8 and predecessor_delivery_id=?9 and state='preparing'", [
    b.conversation_id,
    b.request_id,
    generation,
    b.turn_id,
    b.context_snapshot_id,
    b.resource_id,
    b.lease_id,
    b.manifest_hash,
    predecessor,
  ]));
  if (BigInt(result.changes) !== 1n)
    throw new E('Conflict');
}

async function checkedState(db: Connection, b: Binding, generation: number, predecessor: string, manifest: WorkspaceManifest, scope: ConfirmedWorkspace): Promise<string> {
  await validatePredecessor(db, b, generation, predecessor, scope);
  const [hash, json] = encoded(manifest);
  if (hash !== b.manifest_hash || manifest.identity.conversation_id !== b.conversation_id || manifest.identity.turn_id !== b.turn_id || manifest.identity.lease_id !== b.lease_id || workspaceEnvironmentResourceId(manifest.identity.environment_id) !== b.resource_id || manifest.files.some(file => file.source.resource_id !== `${b.resource_id}/${file.file.path}`)) {
    throw new E('Conflict');
  }
  return storage(async () => {
    const row = await db.get('select state from agent_workspace_generations where conversation_id=?1 and request_id=?2 and generation=?3 and turn_id=?4 and context_snapshot_id=?5 and resource_id=?6 and lease_id=?7 and manifest_hash=?8 and manifest_json=?9 and predecessor_delivery_id=?10', [
      b.conversation_id,
      b.request_id,
      generation,
      b.turn_id,
      b.context_snapshot_id,
      b.resource_id,
      b.lease_id,
      b.manifest_hash,
      json,
      predecessor,
    ]);
    if (row === undefined)
      throw new E('Conflict');
    return String(row.state);
  });
}

export async function approveIn(db: Connection, b: Binding, generation: number, predecessor: string, manifest: WorkspaceManifest, scope: ConfirmedWorkspace): Promise<void> {
  if (await checkedState(db, b, generation, predecessor, manifest, scope) !== 'prepared') {
    throw new E('Denied');
  }
  const changed = await storage(() => db.run("update agent_workspace_generations set state='approved' where conversation_id=?1 and request_id=?2 and generation=?3 and lease_id=?4 and state='prepared'", [b.conversation_id, b.request_id, generation, b.lease_id]));
  if (BigInt(changed.changes) !== 1n)
    throw new E('Conflict');
}

export async function authorize(db: Connection, b: Binding, generation: number, predecessor: string, manifest: WorkspaceManifest, scope: ConfirmedWorkspace): Promise<void> {
  if (await checkedState(db, b, generation, predecessor, manifest, scope) !== 'approved') {
    throw new E('Denied');
  }
}

export async function revokeBindingIn(db: Connection, b: Binding, generation: number, predecessor: string): Promise<void> {
  const changed = await storage(() => db.run("update agent_workspace_generations set state='revoked' where conversation_id=?1 and request_id=?2 and generation=?3 and turn_id=?4 and context_snapshot_id=?5 and resource_id=?6 and lease_id=?7 and manifest_hash=?8 and predecessor_delivery_id=?9", [
    b.conversation_id,
    b.request_id,
    generation,
    b.turn_id,
    b.context_snapshot_id,
    b.resource_id,
    b.lease_id,
    b.manifest_hash,
    predecessor,
  ]));
  if (BigInt(changed.changes) !== 1n)
    throw new E('Conflict');
}

export function readPreparing(db: Connection, c: string, r: string, g: number, p: string, l: string) {
  return readState(db, c, r, g, p, l, 'preparing');
}

export function readPrepared(db: Connection, c: string, r: string, g: number, p: string, l: string) {
  return readState(db, c, r, g, p, l, 'prepared');
}

export async function readApproved(db: Connection, c: string, r: string, g: number, p: string, l: string, scope: ConfirmedWorkspace) {
  const [b, m] = await readState(db, c, r, g, p, l, 'approved');
  await authorize(db, b, g, p, m, scope);
  return [b, m] as const;
}

async function readState(db: Connection, conversation: string, request: string, generation: number, predecessor: string, lease: string, state: string): Promise<readonly [Binding, WorkspaceManifest]> {
  return storage(async () => {
    const row = await db.get('select turn_id,context_snapshot_id,resource_id,manifest_hash,manifest_json from agent_workspace_generations where conversation_id=?1 and request_id=?2 and generation=?3 and predecessor_delivery_id=?4 and lease_id=?5 and state=?6', [conversation, request, generation, predecessor, lease, state]);
    if (row === undefined)
      throw new E('Conflict');
    let b: Binding;
    let m: WorkspaceManifest;
    try {
      b = {
        conversation_id: conversation,
        request_id: request,
        turn_id: stringifyUuid(parseUuid(String(row.turn_id))),
        context_snapshot_id: stringifyUuid(parseUuid(String(row.context_snapshot_id))),
        resource_id: stringifyUuid(parseUuid(String(row.resource_id))),
        lease_id: lease,
        manifest_hash: String(row.manifest_hash),
      };
      if (utf8Length(String(row.manifest_json)) > 32n * 1024n * 1024n)
        throw new Error();
      m = WorkspaceManifestSerde.decode(Buffer.from(String(row.manifest_json)));
    } catch {
      throw new E('Conflict');
    }
    if (encoded(m)[0] !== b.manifest_hash || m.identity.conversation_id !== conversation || m.identity.turn_id !== b.turn_id || m.identity.lease_id !== lease) {
      throw new E('Conflict');
    }
    return [b, m];
  });
}
