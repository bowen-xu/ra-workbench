// Original proposal_undos/editor_restoration.rs, c54f796: inverse business checks reuse the same restoration journal owner.
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { EditorVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import * as applications from '../proposal-applications.mts';
import type { ApplicationScope, EditorRestoration, EditorRestorationAdmission } from '../proposal-applications.mts';
import * as changeSets from '../change-sets.mts';
import { readIn, requireRecoveryIn } from '../proposal-undos.mts';

export async function readEditorRestorationIn(db: Connection, original: ApplicationScope, operation: string, path: string, confirmed: ConfirmedWorkspace): Promise<EditorRestoration | null> {
  const saved = await readIn(db, original, operation, confirmed);
  if (saved === null)
    throw new E('Conflict');
  return applications.readEditorRestorationRecordIn(db, saved.application, path);
}

export async function beginEditorRestorationIn(db: Connection, original: ApplicationScope, operation: string, path: string, restoreId: string, expected: EditorVersion, confirmed: ConfirmedWorkspace): Promise<EditorRestorationAdmission> {
  if (restoreId === original.operation)
    throw new E('Conflict');
  const saved = await readIn(db, original, operation, confirmed);
  if (saved === null)
    throw new E('Conflict');
  const restoration = await applications.readEditorRestorationRecordIn(db, saved.application, path);
  if (restoration !== null) {
    if (restoration.id === restoreId)
      return { kind: 'Existing', value: restoration };
    throw new E('Conflict');
  }
  const file = saved.application.files.find(file => file.path === path);
  if (file === undefined || file.phase !== 'acknowledged' || file.target.kind !== 'Editor' || file.target.result_revision === null || !(file.target.expected.session_id !== expected.session_id || file.target.result_revision === expected.revision) || (await changeSets.readFileOperationIn(db, original.conversation, original.workspaceResource, original.proposal, confirmed)).status !== 'applied') {
    throw new E('Conflict');
  }
  await requireRecoveryIn(db, original, operation, confirmed);
  return applications.beginEditorRestorationRecordIn(db, saved.application, path, restoreId, expected);
}

export async function acknowledgeEditorRestoredIn(db: Connection, original: ApplicationScope, operation: string, path: string, restoreId: string, actual: EditorVersion, confirmed: ConfirmedWorkspace): Promise<void> {
  const saved = await readIn(db, original, operation, confirmed);
  if (saved === null)
    throw new E('Conflict');
  const restoration = await applications.readEditorRestorationRecordIn(db, saved.application, path);
  if (restoration === null || restoration.id !== restoreId || actual.session_id !== restoration.expected.session_id || isNilUuid(actual.revision) || actual.revision === restoration.expected.revision) {
    throw new E('Conflict');
  }
  const file = saved.application.files.find(file => file.path === path);
  if (file === undefined)
    throw new E('Conflict');
  if (restoration.result_revision !== null) {
    if (restoration.result_revision === actual.revision && file.phase === 'restored' && ['recovery_required', 'rolled_back'].includes(saved.application.status)) {
      return;
    }
    throw new E('Conflict');
  }
  if (saved.application.status !== 'recovery_required' || file.phase !== 'acknowledged' || (await changeSets.readFileOperationIn(db, original.conversation, original.workspaceResource, original.proposal, confirmed)).status !== 'applied') {
    throw new E('Conflict');
  }
  return applications.commitEditorRestorationRecordIn(db, operation, path, actual.revision);
}
