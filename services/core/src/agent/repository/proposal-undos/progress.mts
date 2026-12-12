// Original proposal_undos/progress.rs, c54f796: inverse effects have their own receipts and status transitions.
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import * as changeSets from '../change-sets.mts';
import * as applications from '../proposal-applications.mts';
import { storage, savepoint, type ApplicationScope, type DispatchAdmission, type FileReceipt } from '../proposal-applications.mts';
import { readIn, type StoredUndo } from '../proposal-undos.mts';

export async function required(db: Connection, original: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<StoredUndo> {
  const saved = await readIn(db, original, operation, confirmed);
  if (saved === null)
    throw new E('Conflict');
  return saved;
}
const proposal = (db: Connection, o: ApplicationScope, confirmed: ConfirmedWorkspace) => changeSets.readFileOperationIn(db, o.conversation, o.workspaceResource, o.proposal, confirmed);

async function changed(db: Connection, sql: string, operation: string): Promise<void> {
  await storage(async () => {
    if (BigInt((await db.run(sql, [operation])).changes) !== 1n)
      throw new E('Conflict');
  });
}

export async function cancelPendingIn(db: Connection, o: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await required(db, o, operation, confirmed);
  if (saved.application.status === 'rolled_back')
    return;
  if (!['prepared', 'applying', 'recovery_required'].includes(saved.application.status) || saved.application.files.some(file => file.phase !== 'pending') || (await proposal(db, o, confirmed)).status !== 'applied') {
    throw new E('Conflict');
  }
  await changed(db, "update agent_proposal_applications set status='rolled_back',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status in ('prepared','applying','recovery_required')", operation);
}

export async function startIn(db: Connection, o: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await required(db, o, operation, confirmed);
  if (saved.application.status !== 'prepared' || (await proposal(db, o, confirmed)).status !== 'applied') {
    throw new E('Conflict');
  }
  await changed(db, "update agent_proposal_applications set status='applying',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status='prepared'", operation);
}

export async function resumeIn(db: Connection, o: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await required(db, o, operation, confirmed);
  const restoring = await storage(() => db.get('select exists(select 1 from agent_editor_restorations where application_id=?1) as present', [operation]));
  if (saved.application.status !== 'recovery_required' || restoring?.present || !saved.application.files.some(file => file.phase === 'pending') || saved.application.files.some(file => !['pending', 'acknowledged'].includes(file.phase)) || (await proposal(db, o, confirmed)).status !== 'applied') {
    throw new E('Conflict');
  }
  await changed(db, "update agent_proposal_applications set status='applying',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status='recovery_required'", operation);
}

export async function dispatchIn(db: Connection, o: ApplicationScope, operation: string, path: string, confirmed: ConfirmedWorkspace): Promise<DispatchAdmission> {
  const saved = await required(db, o, operation, confirmed);
  return applications.dispatchRecordIn(db, saved.application, path);
}

export async function acknowledgeIn(db: Connection, o: ApplicationScope, operation: string, receipt: FileReceipt, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await required(db, o, operation, confirmed);
  const change = saved.changes.find(change => change.path === receipt.path);
  if (change === undefined)
    throw new E('Conflict');
  return applications.acknowledgeRecordIn(db, saved.application, change, receipt);
}

export async function requireRecoveryIn(db: Connection, o: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await required(db, o, operation, confirmed);
  if (saved.application.status === 'recovery_required')
    return;
  if (saved.application.status !== 'applying')
    throw new E('Conflict');
  await changed(db, "update agent_proposal_applications set status='recovery_required',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status='applying'", operation);
}

export async function finishIn(db: Connection, o: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await required(db, o, operation, confirmed);
  const p = await proposal(db, o, confirmed);
  if (saved.application.status === 'applied' && p.status === 'undone')
    return;
  if (!['applying', 'recovery_required'].includes(saved.application.status) || saved.application.files.some(file => file.phase !== 'acknowledged') || p.status !== 'applied') {
    throw new E('Conflict');
  }
  await storage(() => savepoint(db, 'agent_undo_finish', async () => {
    if (BigInt((await db.run("update agent_proposal_applications set status='applied',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status in ('applying','recovery_required')", [operation])).changes) !== 1n || BigInt((await db.run("update agent_change_sets set status='undone' where id=?1 and status='applied'", [o.proposal])).changes) !== 1n) {
      throw new E('Conflict');
    }
  }));
}
