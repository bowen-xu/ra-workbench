// Original proposal_applications/rollback.rs, c54f796: recovery receipts cannot reopen completed applications.
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { storage, savepoint, readIn, type ApplicationScope } from '../proposal-applications.mts';
import * as changeSets from '../change-sets.mts';

export async function acknowledgeDiskRestoredIn(db: Connection, s: ApplicationScope, path: string, actual: FileVersion | null, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await readIn(db, s, confirmed);
  const file = saved.files.find(file => file.path === path);
  if (file === undefined || file.target.kind !== 'Disk')
    throw new E('Conflict');
  const proposal = await changeSets.readFileOperationIn(db, s.conversation, s.workspaceResource, s.proposal, confirmed);
  const change = proposal.changes.find(change => change.path === path);
  if (change === undefined || !ownedValueEqual(change.before, actual)) {
    throw new E('Conflict');
  }
  if (file.phase === 'restored' && (saved.status === 'recovery_required' && proposal.status === 'recovery_required' || saved.status === 'rolled_back' && proposal.status === 'undone')) {
    return;
  }
  if (saved.status !== 'recovery_required' || proposal.status !== 'recovery_required' || !['dispatched', 'acknowledged', 'conflict'].includes(file.phase)) {
    throw new E('Conflict');
  }
  await storage(async () => {
    if (BigInt((await db.run("update agent_proposal_application_files set phase='restored',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where application_id=?1 and relative_path=?2 and phase in ('dispatched','acknowledged','conflict')", [s.operation, path])).changes) !== 1n) {
      throw new E('Conflict');
    }
  });
}

export async function finishRollbackIn(db: Connection, s: ApplicationScope, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await readIn(db, s, confirmed);
  const proposal = await changeSets.readFileOperationIn(db, s.conversation, s.workspaceResource, s.proposal, confirmed);
  if (saved.status === 'rolled_back' && proposal.status === 'undone')
    return;
  if (saved.status !== 'recovery_required' || proposal.status !== 'recovery_required' || saved.files.some(file => !['pending', 'restored'].includes(file.phase))) {
    throw new E('Conflict');
  }
  await storage(() => savepoint(db, 'agent_application_rollback', async () => {
    if (BigInt((await db.run("update agent_proposal_applications set status='rolled_back',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status='recovery_required'", [s.operation])).changes) !== 1n || BigInt((await db.run("update agent_change_sets set status='undone' where id=?1 and status='recovery_required'", [s.proposal])).changes) !== 1n) {
      throw new E('Conflict');
    }
  }));
}
