// Original change_sets/baseline.rs, c54f796: immutable provenance survives disposable execution copies.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { WorkspaceManifestSerde, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, encoded, owns, visible, type Binding, type ConfirmedWorkspace } from '../execution-workspaces.mts';
/** A change set with the scope its caller had the package confirm: Core's records alone — the submission, the conversation and the binding — and the scope about the binding's resource. The resource's own state is the package's, asked before the caller's connection. */

export async function read(db: Connection, conversation: string, workspaceResource: string, proposal: string, scope: ConfirmedWorkspace): Promise<readonly [Binding, WorkspaceManifest]> {
  const result = await readStored(db, conversation, workspaceResource, proposal);
  await visible(db, result[0], scope);
  return result;
}
/** The same for work already admitted to the change set: the scope about its resource, then the change set and an application of it. */
export async function readFileOperation(db: Connection, conversation: string, workspaceResource: string, proposal: string, scope: ConfirmedWorkspace): Promise<readonly [Binding, WorkspaceManifest]> {
  const result = await readStored(db, conversation, workspaceResource, proposal);
  const b = result[0];
  try {
    owns(scope, b);
    if (!(await db.get("select exists(select 1 from agent_change_sets c where c.conversation_id=?1 and c.request_id=?2 and c.turn_id=?3 and c.context_snapshot_id=?4 and c.resource_id=?5 and c.id=?6 and exists(select 1 from agent_proposal_applications a where a.change_set_id=c.id and a.direction='apply')) as present", [
      b.conversation_id,
      b.request_id,
      b.turn_id,
      b.context_snapshot_id,
      b.resource_id,
      proposal,
    ]))?.present) {
      throw new E('Denied');
    }
    return result;
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}

async function readStored(db: Connection, conversation: string, workspaceResource: string, proposal: string): Promise<readonly [Binding, WorkspaceManifest]> {
  try {
    const row = await db.get('select request_id,turn_id,context_snapshot_id,lease_id,manifest_hash,baseline_json from agent_change_sets where id=?1 and conversation_id=?2 and resource_id=?3 and schema_version=1', [proposal, conversation, workspaceResource]);
    if (row === undefined)
      throw new E('Denied');
    let binding: Binding;
    let manifest: WorkspaceManifest;
    try {
      const id = (value: unknown) => stringifyUuid(parseUuid(String(value)));
      binding = {
        conversation_id: conversation,
        request_id: id(row.request_id),
        turn_id: id(row.turn_id),
        context_snapshot_id: id(row.context_snapshot_id),
        lease_id: id(row.lease_id),
        resource_id: workspaceResource,
        manifest_hash: String(row.manifest_hash),
      };
    } catch {
      throw new Error('InvalidQuery');
    }
    if (utf8Length(String(row.baseline_json)) > 32n * 1024n * 1024n) {
      throw new E('Conflict');
    }
    try {
      manifest = WorkspaceManifestSerde.decode(Buffer.from(String(row.baseline_json)));
    } catch {
      throw new E('Conflict');
    }
    if (encoded(manifest)[0] !== binding.manifest_hash || manifest.identity.conversation_id !== binding.conversation_id || manifest.identity.turn_id !== binding.turn_id || manifest.identity.lease_id !== binding.lease_id) {
      throw new E('Conflict');
    }
    return [binding, manifest];
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}
