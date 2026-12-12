// Original repository/proposal_undos.rs, c54f796: independent inverse baseline and journal leave original apply immutable.
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { isNilUuid, ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import { SourceVersionSerde, validateManifest, type BaselineFile, type FileChange, type FileChangeKind, type SourceVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from './execution-workspaces.mts';
import * as changeSets from './change-sets.mts';
import * as applications from './proposal-applications.mts';
import { storage, savepoint, type ApplicationScope, type StoredApplication } from './proposal-applications.mts';

export * from './proposal-undos/editor-restoration.mts';
export * from './proposal-undos/progress.mts';
export * from './proposal-undos/rollback.mts';
export { recoverOnStartup } from './proposal-undos/startup.mts';
export { rebindPendingEditorTargetsIn } from './proposal-undos/targets.mts';

export interface StoredUndo {
  readonly original_operation: string;
  readonly application: StoredApplication;
  readonly changes: readonly FileChange[];
}

export async function findLatestIn(db: Connection, original: ApplicationScope, confirmed: ConfirmedWorkspace): Promise<StoredUndo | null> {
  const applied = await applications.readIn(db, original, confirmed);
  if (applied.status !== 'applied')
    throw new E('Conflict');
  return storage(async () => {
    const row = await db.get('select operation_id from agent_proposal_undos where original_operation_id=?1 order by rowid desc limit 1', [original.operation]);
    if (row === undefined)
      return null;
    let operation;
    try {
      operation = stringifyUuid(parseUuid(String(row.operation_id)));
    } catch {
      throw new E('Conflict');
    }
    return readIn(db, original, operation, confirmed);
  });
}

export async function readIn(db: Connection, original: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<StoredUndo | null> {
  if (isNilUuid(operation) || operation === original.operation)
    throw new E('Conflict');
  const applied = await applications.readIn(db, original, confirmed);
  if (applied.status !== 'applied')
    throw new E('Conflict');
  return storage(async () => {
    const origin = await db.get('select original_operation_id from agent_proposal_undos where operation_id=?1', [operation]);
    if (origin === undefined) {
      if ((await db.get('select exists(select 1 from agent_proposal_applications where id=?1) as present', [operation]))?.present) {
        throw new E('Conflict');
      }
      return null;
    }
    if (origin.original_operation_id !== original.operation || !(await db.get("select exists(select 1 from agent_proposal_applications where id=?1 and change_set_id=?2 and direction='undo') as present", [operation, original.proposal]))?.present) {
      throw new E('Conflict');
    }
    const proposal = await changeSets.readFileOperationIn(db, original.conversation, original.workspaceResource, original.proposal, confirmed);
    const record = await applications.readRecordIn(db, original.proposal, operation);
    const rows = await db.all('select relative_path,source_json from agent_proposal_undo_sources where operation_id=?1 order by relative_path limit 20001', [operation]);
    if (rows.length !== proposal.changes.length || record.files.length !== rows.length) {
      throw new E('Conflict');
    }
    const changes: FileChange[] = [];
    for (const [index, row] of rows.entries()) {
      const forward = proposal.changes[index];
      const file = record.files[index];
      const path = String(row.relative_path);
      if (forward === undefined || file === undefined || path !== forward.path || file.path !== path) {
        throw new E('Conflict');
      }
      let source: SourceVersion | null = null;
      if (row.source_json !== null) {
        const value = String(row.source_json);
        if (utf8Length(value) > 16n * 1024n)
          throw new E('Conflict');
        try {
          source = SourceVersionSerde.decode(Buffer.from(value));
        } catch {
          throw new E('Conflict');
        }
      }
      const expected = source?.editor ?? null;
      if (!(file.target.kind === 'Disk' && expected === null || file.target.kind === 'Editor' && expected !== null)) {
        throw new E('Conflict');
      }
      changes.push({
        path,
        before: forward.after,
        after: forward.before,
        kind: reverseKind(forward.kind),
        source,
      });
    }
    validate(proposal, changes);
    return {
      original_operation: original.operation,
      application: record,
      changes,
    };
  });
}

export async function beginIn(db: Connection, original: ApplicationScope, operation: string, changes: readonly FileChange[], confirmed: ConfirmedWorkspace): Promise<StoredUndo> {
  const saved = await readIn(db, original, operation, confirmed);
  if (saved !== null)
    return saved;
  const applied = await applications.readIn(db, original, confirmed);
  const proposal = await changeSets.readFileOperationIn(db, original.conversation, original.workspaceResource, original.proposal, confirmed);
  if (applied.status !== 'applied' || proposal.status !== 'applied') {
    throw new E('Conflict');
  }
  validate(proposal, changes);
  return storage(() => savepoint(db, 'agent_undo_begin', async () => {
    await db.run("insert into agent_proposal_applications(id,change_set_id,direction) values(?1,?2,'undo')", [operation, original.proposal]);
    await db.run('insert into agent_proposal_undos(operation_id,original_operation_id) values(?1,?2)', [operation, original.operation]);
    for (const change of changes) {
      const editor = change.source?.editor ?? null;
      await db.run('insert into agent_proposal_application_files(application_id,change_set_id,relative_path,target_kind,expected_editor_session,expected_editor_revision) values(?1,?2,?3,?4,?5,?6)', [
        operation,
        original.proposal,
        change.path,
        editor === null ? 'disk' : 'editor',
        editor?.session_id ?? null,
        editor?.revision ?? null,
      ]);
      let source;
      try {
        source = change.source === null ? null : new TextDecoder().decode(SourceVersionSerde.encode(change.source));
      } catch {
        throw new E('Conflict');
      }
      await db.run('insert into agent_proposal_undo_sources(operation_id,relative_path,source_json) values(?1,?2,?3)', [operation, change.path, source]);
    }
    const result = await readIn(db, original, operation, confirmed);
    if (result === null)
      throw new E('Conflict');
    return result;
  }));
}
export const reverseKind = (kind: FileChangeKind): FileChangeKind => kind === 'added' ? 'deleted' : kind === 'deleted' ? 'added' : 'modified';

function validate(proposal: changeSets.StoredChangeSet, changes: readonly FileChange[]): void {
  if (changes.length !== proposal.changes.length || changes.length === 0) {
    throw new E('Conflict');
  }
  const files: BaselineFile[] = [];
  for (const [index, reverse] of changes.entries()) {
    const forward = proposal.changes[index];
    if (forward === undefined || reverse.path !== forward.path || !ownedValueEqual(reverse.before, forward.after) || !ownedValueEqual(reverse.after, forward.before) || reverse.kind !== reverseKind(forward.kind) || (reverse.before !== null) !== (reverse.source !== null) || forward.source?.editor !== null && forward.source?.editor !== undefined && (reverse.source?.editor ?? null) === null) {
      throw new E('Conflict');
    }
    if (reverse.before !== null && reverse.source !== null) {
      files.push({ file: { path: reverse.path, version: reverse.before }, source: reverse.source });
    }
  }
  try {
    validateManifest({
      schema_version: 1,
      identity: {
        conversation_id: proposal.binding.conversation_id,
        turn_id: proposal.binding.turn_id,
        lease_id: proposal.binding.lease_id,
        environment_id: `workspace:${proposal.binding.resource_id}`,
      },
      files,
    });
  } catch {
    throw new E('Conflict');
  }
}
