// Initial-copy transaction can pause only before file creation; uncertain commit retains the ready copy.
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type { Connection } from '../../../storage/connection.mts';
import type { AppStore } from '../../../storage/index.mts';
import { WorkspaceSubmissionError, checkBinding, validateScope, type WorkspaceSubmissionReceipt } from '../../workspace-submission.mts';
import { read } from '../../repository/submissions.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { ExecutionWorkspaceSnapshot } from '../../execution-workspace-capture.mts';
import { Error as E, open, type PreparedWorkspace } from '../workspace.mts';
import { confirmBoundWorkspace, workspaceSessionKind } from '../../workspace-scope.mts';

export type Attempt<P> = {
  kind: 'Ready';
  prepared: PreparedWorkspace;
} | {
  kind: 'Need';
  input: P;
};

export async function prepare<P>(store: AppStore, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string, resourceId: string, capture: (db: Connection, root: string, scope: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>): Promise<Attempt<P>> {
  const confirmed = await confirmBoundWorkspace({ store }, receipt);
  const db = await store.connection().catch(() => {
    throw new E('Storage');
  });
  let transaction = true;
  try {
    try {
      await db.raw.exec('begin immediate');
    } catch {
      throw new E('Storage');
    }
    await checkBinding(db.raw, receipt.conversation_id, receipt.resource_id);
    let record;
    try {
      record = await read(db.raw, receipt.conversation_id, receipt.request_id);
    } catch (cause) {
      throw new WorkspaceSubmissionError('Input', cause);
    }
    if (!record)
      throw new executionWorkspaces.WorkspaceError('Conflict');
    if (record.context_snapshot_id !== contextSnapshotId || resourceId !== receipt.resource_id) {
      throw new executionWorkspaces.WorkspaceError('Conflict');
    }
    validateScope(record, receipt.resource_id);
    await executionWorkspaces.discard.ensurePreparationAllowed(db.raw, receipt.conversation_id, receipt.request_id);
    if (await executionWorkspaces.read(db.raw, receipt.conversation_id, receipt.request_id, confirmed) !== null) {
      throw new executionWorkspaces.WorkspaceError('Conflict');
    }
    const scope: WorkspaceIdentity = {
      conversation_id: record.conversation_id,
      turn_id: record.turn_id,
      environment_id: `${workspaceSessionKind(store)}:${receipt.resource_id}`,
      lease_id: randomUUID(),
    };
    let root: string;
    try {
      root = await realpath(store.workspaceResourceDirectory());
    } catch {
      throw new E('Storage');
    }
    let snapshot: ExecutionWorkspaceSnapshot;
    try {
      snapshot = await capture(db.raw, root, scope);
    } catch (cause) {
      if (cause instanceof Flow) {
        if (cause.kind === 'need') {
          let confirmed = true;
          try {
            await db.raw.exec('rollback');
            confirmed = !db.raw.inTransaction;
          } catch {
            confirmed = false;
          }
          transaction = false;
          if (!confirmed) {
            db.requireRecovery();
            throw new E('RecoveryRequired');
          }
          return { kind: 'Need', input: cause.need };
        }
        throw cause.failure.error;
      }
      throw cause;
    }
    const copies = await open(store);
    try {
      let lease;
      try {
        lease = await snapshot.create(copies);
      } catch (cause) {
        throw new E('Submission', new WorkspaceSubmissionError('Context', cause));
      }
      let binding;
      try {
        binding = await executionWorkspaces.prepareIn(db.raw, receipt.request_id, receipt.resource_id, lease.manifest(), confirmed);
      } catch (cause) {
        await lease[Symbol.asyncDispose]();
        try {
          await copies.discard(scope);
        } catch {
          throw new E('RecoveryRequired');
        }
        throw E.from(cause);
      }
      try {
        await db.raw.exec('commit');
        transaction = false;
      } catch {
        transaction = false;
        await lease[Symbol.asyncDispose]();
        throw new E('RecoveryRequired');
      }
      return { kind: 'Ready', prepared: { binding, lease } };
    } finally {
      await copies[Symbol.asyncDispose]();
    }
  } finally {
    if (transaction && db.raw.inTransaction) {
      try {
        await db.raw.exec('rollback');
      } catch { }
    }
    await db.close();
  }
}
