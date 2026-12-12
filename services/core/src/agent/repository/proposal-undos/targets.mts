// Original proposal_undos/targets.rs, c54f796: pending target CAS may acquire a new owner after whole-plan preflight.
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { EditorVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { storage, savepoint, type ApplicationScope } from '../proposal-applications.mts';
import { readIn } from '../proposal-undos.mts';

export async function rebindPendingEditorTargetsIn(db: Connection, original: ApplicationScope, operation: string, targets: ReadonlyMap<string, EditorVersion | null>, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await readIn(db, original, operation, confirmed);
  if (saved === null || !['prepared', 'recovery_required'].includes(saved.application.status) || saved.application.files.length !== targets.size || saved.application.files.some(file => !['pending', 'acknowledged'].includes(file.phase))) {
    throw new E('Conflict');
  }
  await storage(() => savepoint(db, 'agent_undo_rebind', async () => {
    for (const file of saved.application.files) {
      if (file.phase === 'acknowledged')
        continue;
      if (!targets.has(file.path))
        throw new E('Conflict');
      const current = targets.get(file.path) ?? null;
      if (file.target.kind === 'Disk' && current === null)
        continue;
      if (file.target.kind !== 'Editor' || file.target.result_revision !== null || current === null) {
        throw new E('Conflict');
      }
      if (ownedValueEqual(file.target.expected, current))
        continue;
      if (file.target.expected.session_id === current.session_id || isNilUuid(current.session_id) || isNilUuid(current.revision)) {
        throw new E('Conflict');
      }
      if (BigInt((await db.run("update agent_proposal_application_files set expected_editor_session=?3,expected_editor_revision=?4,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where application_id=?1 and relative_path=?2 and phase='pending'", [operation, file.path, current.session_id, current.revision])).changes) !== 1n) {
        throw new E('Conflict');
      }
    }
  }));
}
