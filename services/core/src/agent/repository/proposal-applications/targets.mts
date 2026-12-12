// Original proposal_applications/targets.rs, c54f796: renew only undispatched CAS targets after native whole-plan preflight.
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { EditorVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { storage, savepoint, type ApplicationScope, readIn } from '../proposal-applications.mts';

export async function rebindPendingTargetsIn(db: Connection, scope: ApplicationScope, targets: ReadonlyMap<string, EditorVersion | null>, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await readIn(db, scope, confirmed);
  if (saved.files.length !== targets.size || saved.files.some(file => file.phase !== 'pending')) {
    throw new E('Conflict');
  }
  await storage(() => savepoint(db, 'agent_proposal_rebind', async () => {
    for (const file of saved.files) {
      if (!targets.has(file.path))
        throw new E('Conflict');
      const editor = targets.get(file.path) ?? null;
      const previous = file.target.kind === 'Disk' ? null : file.target.expected;
      if (ownedValueEqual(previous, editor))
        continue;
      if (saved.status !== 'recovery_required' || editor === null || isNilUuid(editor.session_id) || isNilUuid(editor.revision)) {
        throw new E('Conflict');
      }
      if (BigInt((await db.run("update agent_proposal_application_files set target_kind='editor',expected_editor_session=?3,expected_editor_revision=?4,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where application_id=?1 and relative_path=?2 and phase='pending'", [scope.operation, file.path, editor.session_id, editor.revision])).changes) !== 1n) {
        throw new E('Conflict');
      }
    }
  }));
}
