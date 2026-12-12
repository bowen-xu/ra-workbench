// Original terminal.rs: resolve generation identity without guessing from proposal timestamps.
import type { Connection } from '../../storage/connection.mts';
import { Confirmation, Error as CommandError, type Scope } from '../workspace-commands.mts';
import type { Acknowledge } from '../workspace-delivery-commands.mts';
import { id, sql } from './repository.mts';

export async function latestBinding(db: Connection, request: Acknowledge): Promise<Confirmation> {
  const scope = request.scope;
  const hasGenerations = await sql(() => db.get(SQL[0], []));
  let generation = null;
  if (Boolean(Object.values(hasGenerations!)[0])) {
    generation = await sql(() => db.get(SQL[1], [scope.conversationId, scope.requestId])) ?? null;
  }
  const saved = generation ?? await sql(() => db.get(SQL[2], [scope.conversationId, scope.requestId]));
  if (saved === undefined || saved === null)
    throw new CommandError('Conflict');
  if (id(String(saved.turn_id)) !== request.turnId || id(String(saved.context_snapshot_id)) !== scope.contextSnapshotId || id(String(saved.resource_id)) !== scope.resourceId) {
    throw new CommandError('Conflict');
  }
  const binding = new Confirmation(scope, request.turnId, id(String(saved.lease_id)), String(saved.manifest_hash));
  binding.binding();
  return binding;
}

export async function latestForScope(db: Connection, scope: Scope): Promise<Confirmation> {
  scope.validate();
  const saved = await sql(() => db.get(SQL[3], [scope.conversationId, scope.requestId, scope.resourceId, scope.contextSnapshotId]));
  if (saved === undefined)
    throw new CommandError('Conflict');
  return latestBinding(db, { scope, turnId: id(String(saved.turn_id)) });
}
const SQL = [
  "select exists(select 1 from sqlite_master where type='table' and name='agent_workspace_generations')",
  "select turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash from agent_workspace_generations where conversation_id=?1 and request_id=?2 order by generation desc limit 1",
  "select turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash from agent_execution_workspaces where conversation_id=?1 and request_id=?2",
  "select turn_id from agent_execution_workspaces where conversation_id=?1 and request_id=?2 and resource_id=?3 and context_snapshot_id=?4",
] as const;
