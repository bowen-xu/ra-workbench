// Original change_sets/read.rs, c54f796: frozen metadata lookup independent of execution grant lifecycle.
import { isNilUuid, utf8Length } from '@research-assistant/agent-core/primitives';
import { SourceVersionSerde, type WorkspaceManifest, type FileChange, type FileVersion, type SourceVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type Binding, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { changesSerde, digest, validateInventory, verifyExisting } from '../change-sets.mts';
import * as baseline from './baseline.mts';

export type ChangeSetStatus = 'pending' | 'rejected' | 'applying' | 'applied' | 'conflict' | 'recovery_required' | 'undone';

export interface StoredChangeSet {
  readonly id: string;
  readonly binding: Binding;
  readonly status: ChangeSetStatus;
  readonly changes: readonly FileChange[];
}

export function readIn(db: Connection, c: string, m: string, id: string, confirmed: ConfirmedWorkspace) {
  return readValidated(db, c, m, id, baseline.read, confirmed);
}

export function readFileOperationIn(db: Connection, c: string, m: string, id: string, confirmed: ConfirmedWorkspace) {
  return readValidated(db, c, m, id, baseline.readFileOperation, confirmed);
}

function side(row: Readonly<Record<string, unknown>>, prefix: string): FileVersion | null {
  const hash = row[prefix + '_sha256'];
  const size = row[prefix + '_size'];
  const mode = row[prefix + '_executable'];
  if (hash === null && size === null && mode === null)
    return null;
  if (typeof hash === 'string' && size !== null && mode !== null) {
    return {
      sha256: hash,
      byte_size: BigInt(size as bigint),
      executable: Boolean(mode),
    };
  }
  throw new Error('InvalidQuery');
}

async function readValidated(db: Connection, conversation: string, workspaceResource: string, id: string, readBaseline: (db: Connection, c: string, m: string, id: string, confirmed: ConfirmedWorkspace) => Promise<readonly [Binding, WorkspaceManifest]>, confirmed: ConfirmedWorkspace): Promise<StoredChangeSet> {
  if ([conversation, workspaceResource, id].some(isNilUuid))
    throw new E('Conflict');
  try {
    const saved = await db.get('select inventory_hash,status from agent_change_sets where id=?1 and conversation_id=?2 and resource_id=?3', [id, conversation, workspaceResource]);
    if (saved === undefined)
      throw new E('Denied');
    const [binding, manifest] = await readBaseline(db, conversation, workspaceResource, id, confirmed);
    const rows = await db.all('select f.relative_path,f.before_sha256,b.byte_size as before_size,f.before_executable,f.after_sha256,a.byte_size as after_size,f.after_executable,f.source_json from agent_change_set_files f left join content_objects b on b.sha256=f.before_sha256 left join content_objects a on a.sha256=f.after_sha256 where f.change_set_id=?1 order by f.relative_path limit 20001', [id]);
    if (rows.length === 0 || rows.length > 20000)
      throw new E('Conflict');
    const changes: FileChange[] = [];
    for (const row of rows) {
      const before = side(row, 'before'), after = side(row, 'after');
      let source: SourceVersion | null = null;
      if (row.source_json !== null) {
        const json = String(row.source_json);
        if (utf8Length(json) > 16n * 1024n)
          throw new E('Conflict');
        try {
          source = SourceVersionSerde.decode(Buffer.from(json));
        } catch {
          throw new E('Conflict');
        }
      }
      const kind = before === null && after !== null ? 'added' : before !== null && after === null ? 'deleted' : before !== null && after !== null ? 'modified' : null;
      if (kind === null)
        throw new E('Conflict');
      changes.push({
        path: String(row.relative_path),
        before,
        after,
        source,
        kind,
      });
    }
    validateInventory(manifest, changes);
    let actual;
    try {
      actual = digest(changesSerde.encode(changes));
    } catch {
      throw new E('Conflict');
    }
    if (actual !== saved.inventory_hash)
      throw new E('Conflict');
    await verifyExisting(db, id, binding, changes);
    const status = String(saved.status);
    if (!['pending', 'rejected', 'applying', 'applied', 'conflict', 'recovery_required', 'undone'].includes(status)) {
      throw new E('Conflict');
    }
    return {
      id,
      binding,
      status: status as ChangeSetStatus,
      changes,
    };
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}
