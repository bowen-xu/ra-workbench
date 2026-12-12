// Original repository/proposal_applications.rs, c54f796: admission only; native whole-plan preflight and caller own commit.
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { EditorVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from './execution-workspaces.mts';
import * as changeSets from './change-sets.mts';
import { readRecordIn, type ApplicationTarget } from './proposal-applications/read.mts';

export * from './proposal-applications/read.mts';
export * from './proposal-applications/progress.mts';
export * from './proposal-applications/editor-restoration.mts';
export * from './proposal-applications/editor-restoration-record.mts';
export * from './proposal-applications/rollback.mts';
export { recoverOnStartup } from './proposal-applications/startup.mts';
export { rebindPendingTargetsIn } from './proposal-applications/targets.mts';
export type ApplicationAdmission = {
  readonly kind: 'Created' | 'Existing';
  readonly operation: string;
};

export async function storage<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}

export async function savepoint<T>(db: Connection, name: string, body: () => Promise<T>): Promise<T> {
  await db.exec('SAVEPOINT ' + name);
  try {
    const value = await body();
    await db.exec('RELEASE ' + name);
    return value;
  } catch (cause) {
    try {
      await db.exec('ROLLBACK TO ' + name);
      await db.exec('RELEASE ' + name);
    } catch { }
    throw cause;
  }
}

export async function existsIn(db: Connection, conversation: string, workspaceResource: string, proposal: string, operation: string, confirmed: ConfirmedWorkspace): Promise<boolean> {
  if ([operation, proposal, conversation, workspaceResource].some(isNilUuid)) {
    throw new E('Conflict');
  }
  return storage(async () => {
    const row = await db.get('select change_set_id,direction from agent_proposal_applications where id=?1', [operation]);
    if (row === undefined)
      return false;
    if (row.change_set_id !== proposal || row.direction !== 'apply') {
      throw new E('Conflict');
    }
    const frozen = await changeSets.readFileOperationIn(db, conversation, workspaceResource, proposal, confirmed);
    const count = await db.get('select count(*) as count from agent_proposal_application_files where application_id=?1', [operation]);
    if (BigInt(count?.count as bigint) !== BigInt(frozen.changes.length)) {
      throw new E('Conflict');
    }
    const saved = await readRecordIn(db, proposal, operation);
    const files = new Map(saved.files.map(file => [file.path, file]));
    for (const change of frozen.changes) {
      const file = files.get(change.path);
      if (file === undefined)
        throw new E('Conflict');
      const valid = file.target.kind === 'Disk' ? change.source?.editor === undefined || change.source?.editor === null : change.kind === 'modified' && change.before !== null && change.after !== null;
      if (!valid)
        throw new E('Conflict');
    }
    return true;
  });
}

export async function beginIn(db: Connection, c: string, m: string, p: string, o: string, confirmed: ConfirmedWorkspace): Promise<ApplicationAdmission> {
  const frozen = await changeSets.readIn(db, c, m, p, confirmed);
  return beginWithTargetsIn(db, c, m, p, o, new Map(frozen.changes.map(change => [change.path, change.source?.editor ?? null])), confirmed);
}

export async function beginWithTargetsIn(db: Connection, conversation: string, workspaceResource: string, proposal: string, operation: string, targets: ReadonlyMap<string, EditorVersion | null>, confirmed: ConfirmedWorkspace): Promise<ApplicationAdmission> {
  if (await existsIn(db, conversation, workspaceResource, proposal, operation, confirmed)) {
    return { kind: 'Existing', operation };
  }
  const frozen = await changeSets.readIn(db, conversation, workspaceResource, proposal, confirmed);
  if (frozen.status !== 'pending' || targets.size !== frozen.changes.length) {
    throw new E('Conflict');
  }
  return storage(() => savepoint(db, 'agent_proposal_admission', async () => {
    await db.run("insert into agent_proposal_applications(id,change_set_id,direction) values(?1,?2,'apply')", [operation, proposal]);
    for (const change of frozen.changes) {
      if (!targets.has(change.path))
        throw new E('Conflict');
      const editor = targets.get(change.path) ?? null;
      if (editor !== null && (isNilUuid(editor.session_id) || isNilUuid(editor.revision)) || editor === null && change.source?.editor !== null && change.source?.editor !== undefined || editor !== null && change.kind !== 'modified') {
        throw new E('Conflict');
      }
      await db.run('insert into agent_proposal_application_files(application_id,change_set_id,relative_path,target_kind,expected_editor_session,expected_editor_revision) values(?1,?2,?3,?4,?5,?6)', [
        operation,
        proposal,
        change.path,
        editor === null ? 'disk' : 'editor',
        editor?.session_id ?? null,
        editor?.revision ?? null,
      ]);
    }
    await db.run("update agent_proposal_applications set status='applying',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1", [operation]);
    if (BigInt((await db.run("update agent_change_sets set status='applying' where id=?1 and status='pending'", [proposal])).changes) !== 1n) {
      throw new E('Conflict');
    }
    return { kind: 'Created', operation };
  }));
}
