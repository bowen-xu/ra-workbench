// Original proposal_applications/progress.rs, c54f796: durable coordinator transitions retain real effect receipts.
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { EditorVersion, FileVersion, FileChange } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { storage, savepoint, readIn, type ApplicationPhase, type StoredApplication } from '../proposal-applications.mts';
import * as changeSets from '../change-sets.mts';

export interface ApplicationScope {
  readonly conversation: string;
  readonly workspaceResource: string;
  readonly proposal: string;
  readonly operation: string;
}
export type DispatchAdmission = {
  readonly kind: 'NewIntent';
} | {
  readonly kind: 'Existing';
  readonly phase: ApplicationPhase;
};

export interface FileReceipt {
  readonly path: string;
  readonly after: FileVersion | null;
  readonly editor: EditorVersion | null;
}
const read = (db: Connection, s: ApplicationScope, confirmed: ConfirmedWorkspace) => readIn(db, s, confirmed);

export async function dispatchIn(db: Connection, scope: ApplicationScope, path: string, confirmed: ConfirmedWorkspace): Promise<DispatchAdmission> {
  return dispatchRecordIn(db, await read(db, scope, confirmed), path);
}

export async function resumeIn(db: Connection, scope: ApplicationScope, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await read(db, scope, confirmed);
  if (saved.files.length === 0 || saved.files.some(file => file.phase !== 'pending')) {
    throw new E('Conflict');
  }
  const proposal = await changeSets.readFileOperationIn(db, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
  if (saved.status === 'applying' && proposal.status === 'applying')
    return;
  if (saved.status !== 'recovery_required' || proposal.status !== 'recovery_required') {
    throw new E('Conflict');
  }
  await storage(() => savepoint(db, 'agent_proposal_resume', async () => {
    if (BigInt((await db.run("update agent_proposal_applications set status='applying',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status='recovery_required'", [scope.operation])).changes) !== 1n || BigInt((await db.run("update agent_change_sets set status='applying' where id=?1 and status='recovery_required'", [scope.proposal])).changes) !== 1n) {
      throw new E('Conflict');
    }
  }));
}

export async function dispatchRecordIn(db: Connection, saved: StoredApplication, path: string): Promise<DispatchAdmission> {
  const file = saved.files.find(file => file.path === path);
  if (file === undefined)
    throw new E('Conflict');
  if (file.phase === 'dispatched' || file.phase === 'acknowledged') {
    return { kind: 'Existing', phase: file.phase };
  }
  if (saved.status !== 'applying' || file.phase !== 'pending')
    throw new E('Conflict');
  return storage(async () => {
    if (BigInt((await db.run("update agent_proposal_application_files set phase='dispatched',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where application_id=?1 and relative_path=?2 and phase='pending'", [saved.operation_id, path])).changes) !== 1n) {
      throw new E('Conflict');
    }
    return { kind: 'NewIntent' };
  });
}

export async function acknowledgeIn(db: Connection, scope: ApplicationScope, receipt: FileReceipt, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await read(db, scope, confirmed);
  const proposal = await changeSets.readFileOperationIn(db, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
  const change = proposal.changes.find(change => change.path === receipt.path);
  if (change === undefined)
    throw new E('Conflict');
  return acknowledgeRecordIn(db, saved, change, receipt);
}

export async function acknowledgeRecordIn(db: Connection, saved: StoredApplication, change: FileChange, receipt: FileReceipt): Promise<void> {
  const file = saved.files.find(file => file.path === receipt.path);
  if (file === undefined || change.path !== receipt.path || !ownedValueEqual(change.after, receipt.after)) {
    throw new E('Conflict');
  }
  let resultRevision: string | null;
  if (file.target.kind === 'Disk' && receipt.editor === null) {
    resultRevision = null;
  } else if (file.target.kind === 'Editor' && receipt.editor !== null && receipt.editor.session_id === file.target.expected.session_id && !isNilUuid(receipt.editor.revision) && receipt.editor.revision !== file.target.expected.revision) {
    resultRevision = receipt.editor.revision;
  } else {
    throw new E('Conflict');
  }
  if (file.phase === 'acknowledged') {
    if ((file.target.kind === 'Disk' ? null : file.target.result_revision) === resultRevision) {
      return;
    }
    throw new E('Conflict');
  }
  if (!['applying', 'recovery_required'].includes(saved.status) || file.phase !== 'dispatched') {
    throw new E('Conflict');
  }
  await storage(async () => {
    if (BigInt((await db.run("update agent_proposal_application_files set phase='acknowledged',result_editor_revision=?3,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where application_id=?1 and relative_path=?2 and phase='dispatched'", [saved.operation_id, receipt.path, resultRevision])).changes) !== 1n) {
      throw new E('Conflict');
    }
  });
}

export function requireRecoveryIn(db: Connection, scope: ApplicationScope, confirmed: ConfirmedWorkspace): Promise<void> {
  return setTerminalIn(db, scope, false, confirmed);
}

export async function finishIn(db: Connection, scope: ApplicationScope, confirmed: ConfirmedWorkspace): Promise<void> {
  const exists = await storage(() => db.get('select exists(select 1 from agent_editor_restorations where application_id=?1) as present', [scope.operation]));
  if (exists?.present)
    throw new E('Conflict');
  return setTerminalIn(db, scope, true, confirmed);
}

async function setTerminalIn(db: Connection, scope: ApplicationScope, finish: boolean, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await read(db, scope, confirmed);
  const proposal = await changeSets.readFileOperationIn(db, scope.conversation, scope.workspaceResource, scope.proposal, confirmed);
  const target = finish ? 'applied' : 'recovery_required';
  if (saved.status === target && proposal.status === target)
    return;
  if (finish && saved.status === 'applied' && proposal.status === 'undone' && (await storage(() => db.get("select exists(select 1 from agent_proposal_undos u join agent_proposal_applications a on a.id=u.operation_id where u.original_operation_id=?1 and a.status='applied') as present", [scope.operation])))?.present) {
    return;
  }
  if (!['applying', 'recovery_required'].includes(saved.status) || !['applying', 'recovery_required'].includes(proposal.status) || finish && saved.files.some(file => file.phase !== 'acknowledged')) {
    throw new E('Conflict');
  }
  await storage(() => savepoint(db, 'agent_proposal_terminal', async () => {
    if (BigInt((await db.run("update agent_proposal_applications set status=?2,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status in ('applying','recovery_required')", [scope.operation, target])).changes) !== 1n || BigInt((await db.run("update agent_change_sets set status=?2 where id=?1 and status in ('applying','recovery_required')", [scope.proposal, target])).changes) !== 1n) {
      throw new E('Conflict');
    }
  }));
}
