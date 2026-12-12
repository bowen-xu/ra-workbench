// Original proposal_undos/rollback.rs, c54f796: compensation receipts belong only to the inverse operation.
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { storage, type ApplicationScope } from '../proposal-applications.mts';
import * as changeSets from '../change-sets.mts';
import { readIn } from '../proposal-undos.mts';

export async function acknowledgeDiskRestoredIn(db: Connection, original: ApplicationScope, operation: string, path: string, actual: FileVersion | null, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await readIn(db, original, operation, confirmed);
  if (saved === null)
    throw new E('Conflict');
  const file = saved.application.files.find(file => file.path === path);
  const change = saved.changes.find(change => change.path === path);
  if (file === undefined || change === undefined || file.target.kind !== 'Disk' || !ownedValueEqual(change.before, actual)) {
    throw new E('Conflict');
  }
  if (file.phase === 'restored' && ['recovery_required', 'rolled_back'].includes(saved.application.status)) {
    return;
  }
  if (saved.application.status !== 'recovery_required' || !['dispatched', 'acknowledged'].includes(file.phase) || (await changeSets.readFileOperationIn(db, original.conversation, original.workspaceResource, original.proposal, confirmed)).status !== 'applied') {
    throw new E('Conflict');
  }
  await storage(async () => {
    if (BigInt((await db.run("update agent_proposal_application_files set phase='restored',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where application_id=?1 and relative_path=?2 and phase in ('dispatched','acknowledged')", [operation, path])).changes) !== 1n) {
      throw new E('Conflict');
    }
  });
}

export async function finishRollbackIn(db: Connection, original: ApplicationScope, operation: string, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await readIn(db, original, operation, confirmed);
  if (saved === null)
    throw new E('Conflict');
  if (saved.application.status === 'rolled_back')
    return;
  if (saved.application.status !== 'recovery_required' || saved.application.files.some(file => !['pending', 'restored'].includes(file.phase)) || (await changeSets.readFileOperationIn(db, original.conversation, original.workspaceResource, original.proposal, confirmed)).status !== 'applied') {
    throw new E('Conflict');
  }
  await storage(async () => {
    if (BigInt((await db.run("update agent_proposal_applications set status='rolled_back',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and status='recovery_required'", [operation])).changes) !== 1n) {
      throw new E('Conflict');
    }
  });
}
