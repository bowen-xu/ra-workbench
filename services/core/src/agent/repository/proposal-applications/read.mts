// Original proposal_applications/read.rs, c54f796: committed progress is observational, never dispatch authority.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { EditorVersion } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../execution-workspaces.mts';
import type { ApplicationScope } from './progress.mts';
import { existsIn, storage } from '../proposal-applications.mts';
import * as changeSets from '../change-sets.mts';

export type ApplicationStatus = 'prepared' | 'applying' | 'applied' | 'recovery_required' | 'rolled_back';
export type ApplicationPhase = 'pending' | 'dispatched' | 'acknowledged' | 'restored' | 'conflict';
export type ApplicationTarget = {
  readonly kind: 'Disk';
} | {
  readonly kind: 'Editor';
  readonly expected: EditorVersion;
  readonly result_revision: string | null;
};

export interface ApplicationFile {
  readonly path: string;
  readonly target: ApplicationTarget;
  readonly phase: ApplicationPhase;
}

export interface StoredApplication {
  readonly operation_id: string;
  readonly proposal_id: string;
  readonly status: ApplicationStatus;
  readonly files: readonly ApplicationFile[];
}

export function uuid(value: string): string {
  try {
    const id = stringifyUuid(parseUuid(value));
    if (isNilUuid(id) || id !== value)
      throw new Error();
    return id;
  } catch {
    throw new E('Conflict');
  }
}
/** The application as committed progress, for the scope it is read under: it exists as an application of the change set, which the scope's confirmed answer made readable. */
export async function readIn(db: Connection, scope: ApplicationScope, confirmed: ConfirmedWorkspace): Promise<StoredApplication> {
  if (!await existsIn(db, scope.conversation, scope.workspaceResource, scope.proposal, scope.operation, confirmed)) {
    throw new E('Denied');
  }
  return readRecordIn(db, scope.proposal, scope.operation);
}

export async function readRecordIn(db: Connection, proposal: string, operation: string): Promise<StoredApplication> {
  return storage(async () => {
    const saved = await db.get('select status from agent_proposal_applications where id=?1', [operation]);
    if (saved === undefined)
      throw new Error('QueryReturnedNoRows');
    const status = String(saved.status);
    if (!['prepared', 'applying', 'applied', 'recovery_required', 'rolled_back'].includes(status)) {
      throw new E('Conflict');
    }
    const rows = await db.all('select relative_path,target_kind,expected_editor_session,expected_editor_revision,phase,result_editor_revision from agent_proposal_application_files where application_id=?1 order by relative_path limit 20001', [operation]);
    const files: ApplicationFile[] = [];
    for (const row of rows) {
      const phase = String(row.phase);
      if (!['pending', 'dispatched', 'acknowledged', 'restored', 'conflict'].includes(phase)) {
        throw new E('Conflict');
      }
      let target: ApplicationTarget;
      if (row.target_kind === 'disk' && row.expected_editor_session === null && row.expected_editor_revision === null && row.result_editor_revision === null) {
        target = { kind: 'Disk' };
      } else if (row.target_kind === 'editor' && typeof row.expected_editor_session === 'string' && typeof row.expected_editor_revision === 'string') {
        const result_revision = row.result_editor_revision === null ? null : uuid(String(row.result_editor_revision));
        if (phase === 'acknowledged' && result_revision === null || phase === 'pending' && result_revision !== null) {
          throw new E('Conflict');
        }
        target = {
          kind: 'Editor',
          expected: {
            session_id: uuid(row.expected_editor_session),
            revision: uuid(row.expected_editor_revision),
          },
          result_revision,
        };
      } else {
        throw new E('Conflict');
      }
      if (status === 'applied' && phase !== 'acknowledged' || status === 'rolled_back' && !['pending', 'restored'].includes(phase) || status === 'prepared' && phase !== 'pending') {
        throw new E('Conflict');
      }
      files.push({
        path: String(row.relative_path),
        target,
        phase: phase as ApplicationPhase,
      });
    }
    if (files.length === 0 || files.length > 20000)
      throw new E('Conflict');
    return {
      operation_id: operation,
      proposal_id: proposal,
      status: status as ApplicationStatus,
      files,
    };
  });
}

export async function findIn(db: Connection, conversation: string, workspaceResource: string, proposal: string, confirmed: ConfirmedWorkspace): Promise<StoredApplication | null> {
  return storage(async () => {
    const operations = await db.all("select id from agent_proposal_applications where change_set_id=?1 and direction='apply' limit 2", [proposal]);
    if (operations.length > 1)
      throw new E('Conflict');
    if (operations.length === 0) {
      await changeSets.readIn(db, conversation, workspaceResource, proposal, confirmed);
      return null;
    }
    return readIn(db, {
      conversation,
      workspaceResource,
      proposal,
      operation: uuid(String(operations[0]?.id)),
    }, confirmed);
  });
}
