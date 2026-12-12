// Original repository/instruction_trust.rs, c54f796: explicit user grants bind the opened directory identity.
import path from 'node:path';
import type { InstructionRootIdentity } from '../instructions.mts';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import { confirmAdmitted, workspaceSessionKind } from '../workspace-scope.mts';
import { WorkspaceError, type ConfirmedWorkspace } from './execution-workspaces.mts';

export class TrustError extends Error {
  constructor(readonly code: 'Storage' | 'Conflict' | 'Inactive' | 'Invalid') {
    super({
      Storage: 'instruction trust unavailable',
      Conflict: 'instruction trust changed',
      Inactive: 'resource is not confirmed',
      Invalid: 'invalid instruction root',
    }[code]);
  }
}

export interface TrustState {
  readonly revision: bigint;
  readonly granted: boolean;
  readonly canonical_path: string;
  readonly device: bigint;
  readonly inode: bigint;
}
/** Asks the package that provides the resource's kind to confirm the scope of a transaction over its trust. No conversation is named: trust belongs to the resource alone, and work Core already admitted needs it usable. The caller asks before taking its own connection (`../workspace-scope.mts`). Refused as this repository states its own refusals — a resource the package does not confirm is `Inactive`, a check that cannot be made is `Storage` — so every caller refuses as it did. */
export async function confirmed(store: AppStore, resource: string): Promise<ConfirmedWorkspace> {
  try {
    return await confirmAdmitted({ store }, workspaceSessionKind(store), resource);
  } catch (cause) {
    throw new TrustError(cause instanceof WorkspaceError && cause.code === 'Denied' ? 'Inactive' : 'Storage');
  }
}
/** The scope names the resource being read; the resource's own state is the package's and is not looked up. */
function named(confirmed: ConfirmedWorkspace, workspaceResource: string): void {
  if (confirmed.resource !== workspaceResource)
    throw new TrustError('Inactive');
}

export async function read(db: Connection, workspaceResource: string, confirmed: ConfirmedWorkspace): Promise<TrustState | null> {
  named(confirmed, workspaceResource);
  try {
    const row = await db.get('select revision,granted,canonical_path,device,inode from agent_workspace_instruction_trust where resource_id=?1', [workspaceResource]);
    if (row === undefined)
      return null;
    const device = BigInt(String(row.device)), inode = BigInt(String(row.inode));
    if (device < 0n || inode < 0n || device > 0xffffffffffffffffn || inode > 0xffffffffffffffffn) {
      throw new Error();
    }
    return {
      revision: BigInt(row.revision as bigint),
      granted: Boolean(row.granted),
      canonical_path: String(row.canonical_path),
      device,
      inode,
    };
  } catch {
    throw new TrustError('Storage');
  }
}

export async function isTrusted(db: Connection, workspaceResource: string, root: InstructionRootIdentity, confirmed: ConfirmedWorkspace): Promise<boolean> {
  const state = await read(db, workspaceResource, confirmed);
  return state !== null && state.granted && state.canonical_path === root.canonicalPath && state.device === root.device && state.inode === root.inode;
}

async function immediate<T>(db: Connection, body: () => Promise<T>): Promise<T> {
  try {
    await db.exec('BEGIN IMMEDIATE');
  } catch {
    throw new TrustError('Storage');
  }
  try {
    const value = await body();
    try {
      await db.exec('COMMIT');
    } catch {
      throw new TrustError('Storage');
    }
    return value;
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}

export async function update(db: Connection, workspaceResource: string, expectedRevision: bigint, root: InstructionRootIdentity, granted: boolean, confirmed: ConfirmedWorkspace): Promise<TrustState> {
  const canonical_path = root.canonicalPath;
  if (canonical_path === '' || canonical_path.includes('\0') || !path.isAbsolute(canonical_path) || expectedRevision >= 9007199254740991n) {
    throw new TrustError('Invalid');
  }
  return immediate(db, async () => {
    const current = await read(db, workspaceResource, confirmed);
    if ((current?.revision ?? 0n) !== expectedRevision) {
      throw new TrustError('Conflict');
    }
    const revision = expectedRevision + 1n;
    try {
      await db.run("insert into agent_workspace_instruction_trust(resource_id,revision,granted,canonical_path,device,inode) values (?1,?2,?3,?4,?5,?6) on conflict(resource_id) do update set revision=excluded.revision,granted=excluded.granted,canonical_path=excluded.canonical_path,device=excluded.device,inode=excluded.inode,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')", [
        workspaceResource,
        revision,
        granted ? 1 : 0,
        canonical_path,
        root.device.toString(),
        root.inode.toString(),
      ]);
    } catch {
      throw new TrustError('Storage');
    }
    return {
      revision,
      granted,
      canonical_path,
      device: root.device,
      inode: root.inode,
    };
  });
}
/** Trust exists only for its record; a deleted record takes it along. */
export async function removeIn(db: Connection, id: string): Promise<void> {
  try {
    await db.run('delete from agent_workspace_instruction_trust where resource_id=?1', [id]);
  } catch {
    throw new TrustError('Storage');
  }
}

export async function revoke(db: Connection, workspaceResource: string, expectedRevision: bigint, confirmed: ConfirmedWorkspace): Promise<bigint> {
  return immediate(db, async () => {
    const state = await read(db, workspaceResource, confirmed);
    if (state === null || state.revision !== expectedRevision || expectedRevision >= 9007199254740991n) {
      throw new TrustError('Conflict');
    }
    const revision = expectedRevision + 1n;
    try {
      await db.run("update agent_workspace_instruction_trust set granted=0,revision=?2,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where resource_id=?1", [workspaceResource, revision]);
    } catch {
      throw new TrustError('Storage');
    }
    return revision;
  });
}
