// Original repository/change_sets.rs, c54f796: publish complete immutable inventories inside caller-owned transaction.
import { createHash } from 'node:crypto';
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { compare, FileChangeSerde, SourceVersionSerde, type FileChange, type WorkspaceManifest, type WorkspaceFile } from '@research-assistant/agent-core/workspace';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { Connection } from '../../storage/connection.mts';
import * as workspaces from './execution-workspaces.mts';
import { WorkspaceError as E, type Binding, type ConfirmedWorkspace } from './execution-workspaces.mts';
import * as baseline from './change-sets/baseline.mts';
import { readIn, type StoredChangeSet } from './change-sets/read.mts';

export { readIn };
export { readFileOperationIn } from './change-sets/read.mts';
export type { ChangeSetStatus, StoredChangeSet } from './change-sets/read.mts';
export const changesSerde = defineSerde<readonly FileChange[]>({ kind: 'array', item: FileChangeSerde.shape });
export const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function sourceJson(change: FileChange): string | null {
  try {
    return change.source === null ? null : new TextDecoder().decode(SourceVersionSerde.encode(change.source));
  } catch {
    throw new E('Conflict');
  }
}

export function validateInventory(baseline: WorkspaceManifest, changes: readonly FileChange[]): void {
  const result = new Map(baseline.files.map(file => [file.file.path, file.file]));
  for (const change of changes) {
    if (change.after !== null) {
      result.set(change.path, { path: change.path, version: change.after });
    } else {
      result.delete(change.path);
    }
  }
  let canonical;
  try {
    canonical = compare(baseline, [...result.values()].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))));
  } catch {
    throw new E('Conflict');
  }
  if (!ownedValueEqual(canonical, changes))
    throw new E('Conflict');
}

export async function verifyExisting(db: Connection, id: string, b: Binding, changes: readonly FileChange[]): Promise<void> {
  try {
    const matches = (await db.get('select exists(select 1 from agent_change_sets where id=?1 and turn_id=?2 and context_snapshot_id=?3 and resource_id=?4 and lease_id=?5 and manifest_hash=?6 and schema_version=1) as present', [id, b.turn_id, b.context_snapshot_id, b.resource_id, b.lease_id, b.manifest_hash]))?.present;
    const count = await db.get('select count(*) as count from agent_change_set_files where change_set_id=?1', [id]);
    if (!matches || BigInt(count?.count as bigint) !== BigInt(changes.length)) {
      throw new E('Conflict');
    }
    for (const change of changes) {
      if (!(await db.get('select exists(select 1 from agent_change_set_files where change_set_id=?1 and relative_path=?2 and before_sha256 is ?3 and after_sha256 is ?4 and before_executable is ?5 and after_executable is ?6 and source_json is ?7) as present', [
        id,
        change.path,
        change.before?.sha256 ?? null,
        change.after?.sha256 ?? null,
        change.before === null ? null : change.before.executable ? 1 : 0,
        change.after === null ? null : change.after.executable ? 1 : 0,
        sourceJson(change),
      ]))?.present) {
        throw new E('Conflict');
      }
    }
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}

export async function publishIn(db: Connection, id: string, binding: Binding, changes: readonly FileChange[], scope: workspaces.ConfirmedWorkspace): Promise<string> {
  if (isNilUuid(id) || changes.length === 0 || changes.length > 20000) {
    throw new E('Conflict');
  }
  const manifest = await workspaces.readBindingForReview(db, binding, scope);
  validateInventory(manifest, changes);
  let json;
  try {
    json = changesSerde.encode(changes);
  } catch {
    throw new E('Conflict');
  }
  if (json.length > 32 * 1024 * 1024)
    throw new E('Conflict');
  const hash = digest(json);
  try {
    for (const change of changes) {
      for (const version of [change.before, change.after]) {
        if (version !== null) {
          const size = await db.get('select byte_size from content_objects where sha256=?1', [version.sha256]);
          if (size === undefined || BigInt(size.byte_size as bigint) !== version.byte_size) {
            throw new E('Conflict');
          }
        }
      }
    }
    const previous = await db.get('select id from agent_change_sets where conversation_id=?1 and request_id=?2 and lease_id=?3 and inventory_hash=?4', [binding.conversation_id, binding.request_id, binding.lease_id, hash]);
    if (previous !== undefined) {
      await verifyExisting(db, String(previous.id), binding, changes);
      let savedId;
      try {
        savedId = stringifyUuid(parseUuid(String(previous.id)));
      } catch {
        throw new E('Conflict');
      }
      if (isNilUuid(savedId))
        throw new E('Conflict');
      const [saved, base] = await baseline.read(db, binding.conversation_id, binding.resource_id, savedId, scope);
      if (!ownedValueEqual(saved, binding) || !ownedValueEqual(base, manifest)) {
        throw new E('Conflict');
      }
      return savedId;
    }
    await db.exec('SAVEPOINT agent_change_set_publish');
    try {
      await db.run('insert into agent_change_sets(id,conversation_id,request_id,turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,inventory_hash,schema_version,baseline_json) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,1,?10)', [
        id,
        binding.conversation_id,
        binding.request_id,
        binding.turn_id,
        binding.context_snapshot_id,
        binding.resource_id,
        binding.lease_id,
        binding.manifest_hash,
        hash,
        workspaces.encoded(manifest)[1],
      ]);
      for (const change of changes) {
        await db.run('insert into agent_change_set_files(change_set_id,relative_path,before_sha256,after_sha256,before_executable,after_executable,source_json) values(?1,?2,?3,?4,?5,?6,?7)', [
          id,
          change.path,
          change.before?.sha256 ?? null,
          change.after?.sha256 ?? null,
          change.before === null ? null : change.before.executable ? 1 : 0,
          change.after === null ? null : change.after.executable ? 1 : 0,
          sourceJson(change),
        ]);
      }
      await db.exec('RELEASE agent_change_set_publish');
    } catch (cause) {
      try {
        await db.exec('ROLLBACK TO agent_change_set_publish');
        await db.exec('RELEASE agent_change_set_publish');
      } catch { }
      throw cause;
    }
    return id;
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}

export async function rejectIn(db: Connection, conversation: string, workspaceResource: string, id: string, confirmed: ConfirmedWorkspace): Promise<StoredChangeSet> {
  const proposal = await readIn(db, conversation, workspaceResource, id, confirmed);
  if (proposal.status === 'rejected')
    return proposal;
  if (proposal.status !== 'pending')
    throw new E('Conflict');
  try {
    if (BigInt((await db.run("update agent_change_sets set status='rejected' where id=?1 and status='pending'", [id])).changes) !== 1n) {
      throw new E('Conflict');
    }
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
  return { ...proposal, status: 'rejected' };
} /** A record that change sets still refer to is not deleted; change sets are immutable history. */
export async function refersTo(db: Connection, id: string): Promise<boolean> {
  try {
    return Boolean((await db.get('select exists(select 1 from agent_change_sets where resource_id=?1) as present', [id]))?.present);
  } catch {
    throw new E('Storage');
  }
}
