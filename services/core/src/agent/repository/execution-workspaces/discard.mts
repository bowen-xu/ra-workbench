// Original execution_workspaces/discard.rs, c54f796: durable reviewed discard intent, never filesystem deletion.
import { validateManifest, type WorkspaceIdentity, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, readMetadataUnscoped, type Binding } from '../execution-workspaces.mts';
import * as recovery from './discard/recovery.mts';

export { recovery };

export class Request {
  constructor(readonly operation_id: string, readonly binding: Binding, readonly environment_id: string, readonly inventory_hash: string) { }
  identity(): WorkspaceIdentity {
    return {
      conversation_id: this.binding.conversation_id,
      turn_id: this.binding.turn_id,
      environment_id: this.environment_id,
      lease_id: this.binding.lease_id,
    };
  }
  validate(): void {
    const b = this.binding;
    if ([
      this.operation_id,
      b.conversation_id,
      b.request_id,
      b.turn_id,
      b.context_snapshot_id,
      b.resource_id,
      b.lease_id,
    ].some(isNilUuid) || ![b.manifest_hash, this.inventory_hash].every(hash => /^[0-9a-f]{64}$/u.test(hash))) {
      throw new E('Conflict');
    }
    try {
      validateManifest({
        schema_version: 1,
        identity: this.identity(),
        files: [],
      });
    } catch {
      throw new E('Conflict');
    }
  }
}
export type State = 'Pending' | 'Complete';

async function sql<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}

export async function baseline(db: Connection, request: Request): Promise<WorkspaceManifest> {
  request.validate();
  const b = request.binding;
  const saved = await readMetadataUnscoped(db, b.conversation_id, b.request_id);
  if (saved === null || !ownedValueEqual(saved[0], b) || !ownedValueEqual(saved[1].identity, request.identity())) {
    throw new E('Conflict');
  }
  return saved[1];
}

export async function ensurePreparationAllowed(db: Connection, conversation: string, request: string): Promise<void> {
  const row = await sql(() => db.get('select exists(select 1 from agent_workspace_discards where conversation_id=?1 and request_id=?2) as present', [conversation, request]));
  if (row?.present)
    throw new E('Denied');
}

export async function read(db: Connection, request: Request): Promise<State | null> {
  request.validate();
  const b = request.binding;
  return sql(async () => {
    const rows = await db.all('select operation_id, conversation_id, request_id, turn_id, context_snapshot_id, resource_id, lease_id, environment_id, manifest_hash, inventory_hash, state from agent_workspace_discards where operation_id=?1 or (conversation_id=?2 and request_id=?3) or lease_id=?4', [request.operation_id, b.conversation_id, b.request_id, b.lease_id]);
    const row = rows[0];
    if (row === undefined)
      return null;
    const [saved, state] = recovery.decode(row);
    if (!ownedValueEqual(saved, request))
      throw new E('Conflict');
    if (state === 'pending')
      return 'Pending' as const;
    if (state === 'complete')
      return 'Complete';
    throw new E('Conflict');
  });
}

async function savepoint<T>(db: Connection, body: () => Promise<T>): Promise<T> {
  await db.exec('SAVEPOINT agent_workspace_discard');
  try {
    const value = await body();
    await db.exec('RELEASE agent_workspace_discard');
    return value;
  } catch (cause) {
    try {
      await db.exec('ROLLBACK TO agent_workspace_discard');
      await db.exec('RELEASE agent_workspace_discard');
    } catch { }
    throw cause;
  }
}

export async function beginIn(db: Connection, request: Request): Promise<State> {
  const old = await read(db, request);
  if (old !== null)
    return old;
  const b = request.binding;
  await baseline(db, request);
  return sql(async () => {
    if ((await db.get("select exists(select 1 from agent_items s where s.conversation_id=?1 and json_extract(s.payload_json,'$.payload.type')='turnStarted' and json_extract(s.payload_json,'$.payload.turnId')=?2 and not exists(select 1 from agent_items f where f.conversation_id=s.conversation_id and json_extract(f.payload_json,'$.payload.type')='turnFinished' and json_extract(f.payload_json,'$.payload.turnId')=?2)) as active", [b.conversation_id, b.turn_id]))?.active) {
      throw new E('Denied');
    }
    return savepoint(db, async () => {
      await db.run("update agent_execution_workspaces set state='revoked' where conversation_id=?1 and request_id=?2", [b.conversation_id, b.request_id]);
      await db.run('insert into agent_workspace_discards(operation_id,conversation_id,request_id,turn_id,context_snapshot_id,resource_id,lease_id,environment_id,manifest_hash,inventory_hash) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)', [
        request.operation_id,
        b.conversation_id,
        b.request_id,
        b.turn_id,
        b.context_snapshot_id,
        b.resource_id,
        b.lease_id,
        request.environment_id,
        b.manifest_hash,
        request.inventory_hash,
      ]);
      return 'Pending' as const;
    });
  });
}

export async function completeIn(db: Connection, request: Request): Promise<void> {
  const state = await read(db, request);
  if (state === null)
    throw new E('Conflict');
  const b = request.binding;
  await sql(async () => {
    if (state === 'Complete') {
      if ((await db.get('select exists(select 1 from agent_execution_workspaces where conversation_id=?1 and request_id=?2) as present', [b.conversation_id, b.request_id]))?.present) {
        throw new E('Conflict');
      }
      return;
    }
    await baseline(db, request);
    await savepoint(db, async () => {
      await db.run("update agent_workspace_discards set state='complete',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where operation_id=?1 and state='pending'", [request.operation_id]);
      const changed = await db.run('delete from agent_execution_workspaces where conversation_id=?1 and request_id=?2 and lease_id=?3 and manifest_hash=?4', [b.conversation_id, b.request_id, b.lease_id, b.manifest_hash]);
      if (BigInt(changed.changes) !== 1n)
        throw new E('Conflict');
    });
  });
}
