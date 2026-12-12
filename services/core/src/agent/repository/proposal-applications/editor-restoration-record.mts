// Original proposal_applications/editor_restoration_record.rs, c54f796: receipt and restored phase share a savepoint.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { EditorVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E } from '../execution-workspaces.mts';
import { storage, savepoint, type StoredApplication, type EditorRestoration, type EditorRestorationAdmission } from '../proposal-applications.mts';

export async function readEditorRestorationRecordIn(db: Connection, saved: StoredApplication, path: string): Promise<EditorRestoration | null> {
  if (!saved.files.some(file => file.path === path && file.target.kind === 'Editor')) {
    throw new E('Conflict');
  }
  return storage(async () => {
    const row = await db.get('select restore_id,editor_session,expected_revision,result_revision from agent_editor_restorations where application_id=?1 and relative_path=?2', [saved.operation_id, path]);
    if (row === undefined)
      return null;
    const parse = (value: unknown) => {
      try {
        const id = stringifyUuid(parseUuid(String(value)));
        if (isNilUuid(id))
          throw new Error();
        return id;
      } catch {
        throw new E('Conflict');
      }
    };
    return {
      id: parse(row.restore_id),
      expected: { session_id: parse(row.editor_session), revision: parse(row.expected_revision) },
      result_revision: row.result_revision === null ? null : parse(row.result_revision),
    };
  });
}

export async function beginEditorRestorationRecordIn(db: Connection, saved: StoredApplication, path: string, restoreId: string, expected: EditorVersion): Promise<EditorRestorationAdmission> {
  if (isNilUuid(restoreId) || restoreId === saved.operation_id || isNilUuid(expected.session_id) || isNilUuid(expected.revision)) {
    throw new E('Conflict');
  }
  const old = await readEditorRestorationRecordIn(db, saved, path);
  if (old !== null) {
    if (old.id !== restoreId || !ownedValueEqual(old.expected, expected)) {
      throw new E('Conflict');
    }
    return { kind: 'Existing', value: old };
  }
  await storage(() => db.run('insert into agent_editor_restorations(application_id,relative_path,restore_id,editor_session,expected_revision) values(?1,?2,?3,?4,?5)', [saved.operation_id, path, restoreId, expected.session_id, expected.revision]));
  return {
    kind: 'Created',
    value: {
      id: restoreId,
      expected: structuredClone(expected),
      result_revision: null,
    },
  };
}

export async function commitEditorRestorationRecordIn(db: Connection, operation: string, path: string, revision: string): Promise<void> {
  await storage(() => savepoint(db, 'agent_editor_restoration', async () => {
    if (BigInt((await db.run('update agent_editor_restorations set result_revision=?3 where application_id=?1 and relative_path=?2 and result_revision is null', [operation, path, revision])).changes) !== 1n || BigInt((await db.run("update agent_proposal_application_files set phase='restored',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where application_id=?1 and relative_path=?2 and phase='acknowledged'", [operation, path])).changes) !== 1n) {
      throw new E('Conflict');
    }
  }));
}
