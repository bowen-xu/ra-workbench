// Original proposal_applications/editor_restoration.rs, c54f796: compensating editor intent never dispatches the editor.
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { EditorVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import { readIn, type ApplicationScope } from '../proposal-applications.mts';
import { readEditorRestorationRecordIn, beginEditorRestorationRecordIn, commitEditorRestorationRecordIn } from './editor-restoration-record.mts';
import * as changeSets from '../change-sets.mts';

export interface EditorRestoration {
  readonly id: string;
  readonly expected: EditorVersion;
  readonly result_revision: string | null;
}
export type EditorRestorationAdmission = {
  readonly kind: 'Created' | 'Existing';
  readonly value: EditorRestoration;
};

export async function readEditorRestorationIn(db: Connection, s: ApplicationScope, path: string, confirmed: ConfirmedWorkspace): Promise<EditorRestoration | null> {
  const saved = await readIn(db, s, confirmed);
  return readEditorRestorationRecordIn(db, saved, path);
}

export async function beginEditorRestorationIn(db: Connection, s: ApplicationScope, path: string, id: string, expected: EditorVersion, confirmed: ConfirmedWorkspace): Promise<EditorRestorationAdmission> {
  const saved = await readIn(db, s, confirmed);
  return beginEditorRestorationRecordIn(db, saved, path, id, expected);
}

export async function acknowledgeEditorRestoredIn(db: Connection, s: ApplicationScope, path: string, restoreId: string, actual: EditorVersion, confirmed: ConfirmedWorkspace): Promise<void> {
  const restoration = await readEditorRestorationIn(db, s, path, confirmed);
  if (restoration === null || restoration.id !== restoreId || actual.session_id !== restoration.expected.session_id || isNilUuid(actual.revision) || actual.revision === restoration.expected.revision) {
    throw new E('Conflict');
  }
  const saved = await readIn(db, s, confirmed);
  const file = saved.files.find(file => file.path === path);
  const proposal = await changeSets.readFileOperationIn(db, s.conversation, s.workspaceResource, s.proposal, confirmed);
  if (file === undefined)
    throw new E('Conflict');
  if (restoration.result_revision !== null) {
    if (restoration.result_revision === actual.revision && file.phase === 'restored' && (saved.status === 'recovery_required' && proposal.status === 'recovery_required' || saved.status === 'rolled_back' && proposal.status === 'undone')) {
      return;
    }
    throw new E('Conflict');
  }
  if (saved.status !== 'recovery_required' || proposal.status !== 'recovery_required' || file.phase !== 'acknowledged') {
    throw new E('Conflict');
  }
  return commitEditorRestorationRecordIn(db, s.operation, path, actual.revision);
}
