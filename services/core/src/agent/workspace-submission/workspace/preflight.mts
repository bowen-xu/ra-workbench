// Read-only acceptance checks grant no dispatch authority; an actual application revalidates its complete intent.
import { realpath } from 'node:fs/promises';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { WorkspaceIdentity, EditorVersion, FileVersion, FileChange } from '@research-assistant/agent-core/workspace';
import { FileVersionSerde, checkSource } from '@research-assistant/agent-core/workspace';
import type { ExecutionWorkspaceRequest, ExecutionWorkspaceSnapshot } from '../../execution-workspace-capture.mts';
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../../workspace-submission.mts';
import * as changeSets from '../../repository/change-sets.mts';
import type { StoredChangeSet, ChangeSetStatus } from '../../repository/change-sets.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import { ProposalObjects } from '../../workspace.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSetOf } from '../workspace.mts';
import { workspaceSessionKind } from '../../workspace-scope.mts';
import { replacementText } from './apply-editor.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export interface ApplicationPreflight {
  targets: Map<string, EditorVersion | null>;
  proposal: StoredChangeSet;
}
type EditorBinding = 'FrozenSource' | 'CurrentSession';

export function preflightProposal(self: WorkspaceSubmissionService, conversation: string, proposal: string, request: ExecutionWorkspaceRequest) {
  return worker(async () => {
    const confirmed = await confirmChangeSetOf({ store: self.store }, request.resourceId);
    const content = await self.store.contentRead().catch(() => {
      throw new E('Storage');
    });
    try {
      const db = await self.store.connection().catch(() => {
        throw new E('Storage');
      });
      try {
        try {
          await db.raw.exec('begin');
        } catch {
          throw new E('Storage');
        }
        try {
          return await preflightIn(self.store, db.raw, conversation, proposal, request, confirmed);
        } finally {
          if (db.raw.inTransaction) {
            try {
              await db.raw.exec('rollback');
            } catch { }
          }
        }
      } finally {
        await db.close();
      }
    } finally {
      content.release();
    }
  });
}

export async function preflightIn(store: AppStore, tx: Connection, conversation: string, proposal: string, request: ExecutionWorkspaceRequest, confirmed: ConfirmedWorkspace) {
  const frozen = await changeSets.readIn(tx, conversation, request.resourceId, proposal, confirmed);
  try {
    return (await preflightWithStatus(store, tx, frozen, request.resourceId, 'FrozenSource', status => status === 'pending', (db, root, scope) => staticSnapshot(store, db, root, scope, request))).proposal;
  } catch (cause) {
    if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
      throw cause.intoStatic();
    }
    throw cause;
  }
}

export async function preflightApplicationInWithSnapshot<P>(store: AppStore, tx: Connection, conversation: string, proposal: string, workspaceResource: string, capture: (db: Connection, root: string, scope: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>, confirmed: ConfirmedWorkspace) {
  let frozen;
  try {
    frozen = await changeSets.readIn(tx, conversation, workspaceResource, proposal, confirmed);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  return preflightWithStatus(store, tx, frozen, workspaceResource, 'CurrentSession', status => status === 'pending', capture);
}

export async function preflightResumeInWithSnapshot<P>(store: AppStore, tx: Connection, conversation: string, proposal: string, workspaceResource: string, capture: (db: Connection, root: string, scope: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>, confirmed: ConfirmedWorkspace) {
  let frozen;
  try {
    frozen = await changeSets.readFileOperationIn(tx, conversation, workspaceResource, proposal, confirmed);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  return preflightWithStatus(store, tx, frozen, workspaceResource, 'CurrentSession', status => status === 'applying' || status === 'recovery_required', capture);
}

export async function staticSnapshot(store: AppStore, db: Connection, root: string, scope: WorkspaceIdentity, request: ExecutionWorkspaceRequest) {
  try {
    return await store.snapshotExecutionWorkspaceIn(db, root, scope, request, () => { });
  } catch (cause) {
    throw Flow.original(new E('Submission', new WorkspaceSubmissionError('Context', cause)));
  }
}

async function preflightWithStatus<P>(store: AppStore, tx: Connection, frozen: StoredChangeSet, workspaceResource: string, editorBinding: EditorBinding, allowedStatus: (status: ChangeSetStatus) => boolean, capture: (db: Connection, root: string, scope: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>): Promise<ApplicationPreflight> {
  if (!allowedStatus(frozen.status)) {
    throw Flow.original(new E('Binding', new executionWorkspaces.WorkspaceError('Conflict')));
  }
  let root: string;
  try {
    root = await realpath(store.workspaceResourceDirectory());
  } catch {
    throw Flow.original(new E('Storage'));
  }
  const current = await capture(tx, root, {
    conversation_id: frozen.binding.conversation_id,
    turn_id: frozen.binding.turn_id,
    lease_id: frozen.binding.lease_id,
    environment_id: `${workspaceSessionKind(store)}:${workspaceResource}`,
  });
  try {
    return await verifySnapshot(store, tx, frozen, current, root, editorBinding);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
}

function versionEqual(a: FileVersion | null, b: FileVersion | null) {
  return a === null || b === null ? a === b : Buffer.from(FileVersionSerde.encode(a)).equals(Buffer.from(FileVersionSerde.encode(b)));
}

async function verifySnapshot(store: AppStore, tx: Connection, frozen: StoredChangeSet, current: ExecutionWorkspaceSnapshot, root: string, editorBinding: EditorBinding): Promise<ApplicationPreflight> {
  let objectRoot: string;
  try {
    objectRoot = await realpath(store.contentDirectory());
  } catch {
    throw new E('Storage');
  }
  const objects = await ProposalObjects.open(objectRoot);
  try {
    const sources = new Map(current.manifest.files.map(file => [file.file.path, file]));
    const targets = new Map<string, EditorVersion | null>();
    for (const change of frozen.changes) {
      const actual = sources.get(change.path);
      if (editorBinding === 'CurrentSession' && actual?.source.editor !== null && actual?.source.editor !== undefined) {
        const expected = change.source;
        if (expected === null)
          throw new executionWorkspaces.WorkspaceError('Conflict');
        const live = actual.source;
        const savedFrozenBuffer = expected.editor !== null && change.before !== null && live.revision === `sha256:${change.before.sha256}`;
        if (expected.resource_id !== live.resource_id || expected.revision !== live.revision && !savedFrozenBuffer) {
          throw new executionWorkspaces.WorkspaceError('Conflict');
        }
      } else {
        try {
          checkSource(change, actual?.source ?? null);
        } catch {
          throw new executionWorkspaces.WorkspaceError('Conflict');
        }
      }
      if (!versionEqual(change.before, actual?.file.version ?? null)) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      if (change.before === null) {
        try {
          await store.checkAbsentWorkspaceFile(root, frozen.binding.resource_id, change.path);
        } catch (cause) {
          throw new WorkspaceSubmissionError('Context', cause);
        }
      }
      for (const version of [change.before, change.after]) {
        if (version !== null) {
          let row;
          try {
            row = await tx.get(SQL['workspace/preflight.rs:verify_snapshot'][0], [version.sha256]);
            if (!row)
              throw new globalThis.Error('QueryReturnedNoRows');
          } catch {
            throw new E('Storage');
          }
          await objects.verifyRegistered(version, String(row.relative_path));
        }
      }
      if (actual?.source.editor !== null && actual?.source.editor !== undefined) {
        await replacementText(tx, objects, change);
      }
      targets.set(change.path, structuredClone(actual?.source.editor ?? null));
    }
    return { proposal: frozen, targets };
  } finally {
    await objects[Symbol.asyncDispose]();
  }
}
