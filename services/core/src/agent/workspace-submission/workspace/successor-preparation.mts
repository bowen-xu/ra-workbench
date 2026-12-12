// Durable successor intent precedes copy creation; uncertainty never discards a possibly referenced copy.
import { realpath } from 'node:fs/promises';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { ExecutionWorkspaceSnapshot } from '../../execution-workspace-capture.mts';
import { WorkspaceSubmissionError, checkBinding, validateScope, type WorkspaceSubmissionReceipt } from '../../workspace-submission.mts';
import { read } from '../../repository/submissions.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, open, bindingEqual, manifestEqual } from '../workspace.mts';
import { confirmBoundWorkspace, workspaceSessionKind } from '../../workspace-scope.mts';
import { consentWithSource, consentTransaction } from './consent.mts';
import type { Attempt } from './preparation.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from '../original-sql.mts';

export interface Successor {
  generation: number;
  predecessor: string;
  leaseId: string;
}

export async function prepare<P>(store: AppStore, receipt: WorkspaceSubmissionReceipt, contextSnapshotId: string, successor: Successor, resourceId: string, capture: (db: Connection, root: string, scope: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>): Promise<Attempt<P>> {
  const { generation, predecessor, leaseId } = successor;
  if (leaseId === '00000000-0000-0000-0000-000000000000' || resourceId !== receipt.resource_id) {
    throw new executionWorkspaces.WorkspaceError('Conflict');
  }
  const confirmed = await confirmBoundWorkspace({ store }, receipt);
  let root: string;
  try {
    root = await realpath(store.workspaceResourceDirectory());
  } catch {
    throw new E('Storage');
  }
  let captured;
  try {
    captured = await consentWithSource(store, async (tx) => {
      let scope: WorkspaceIdentity;
      try {
        await checkBinding(tx, receipt.conversation_id, receipt.resource_id);
        let record;
        try {
          record = await read(tx, receipt.conversation_id, receipt.request_id);
        } catch (cause) {
          throw new WorkspaceSubmissionError('Input', cause);
        }
        if (!record || record.context_snapshot_id !== contextSnapshotId) {
          throw new executionWorkspaces.WorkspaceError('Conflict');
        }
        validateScope(record, receipt.resource_id);
        let row;
        try {
          row = await tx.get(SQL['workspace/successor_preparation.rs:prepare'][0], [receipt.conversation_id, receipt.request_id, generation, leaseId]);
          if (!row)
            throw new globalThis.Error('QueryReturnedNoRows');
        } catch {
          throw new E('Storage');
        }
        if (Boolean(Object.values(row)[0]))
          throw new E('RecoveryRequired');
        scope = {
          conversation_id: receipt.conversation_id,
          turn_id: record.turn_id,
          environment_id: `${workspaceSessionKind(store)}:${receipt.resource_id}`,
          lease_id: leaseId,
        };
      } catch (cause) {
        throw Flow.original(E.from(cause));
      }
      const snapshot = await capture(tx, root, scope);
      let binding;
      try {
        binding = await executionWorkspaces.generation.prepareIn(tx, receipt.request_id, receipt.resource_id, generation, predecessor, snapshot.manifest, confirmed);
      } catch (cause) {
        throw Flow.original(E.from(cause));
      }
      return { snapshot, binding };
    });
  } catch (cause) {
    if (cause instanceof Flow) {
      if (cause.kind === 'need')
        return { kind: 'Need', input: cause.need };
      throw cause.failure.error;
    }
    throw cause;
  }
  const { snapshot, binding } = captured;
  const expected = structuredClone(snapshot.manifest);
  let copies;
  try {
    copies = await open(store);
  } catch {
    throw new E('RecoveryRequired');
  }
  try {
    let lease;
    try {
      lease = await snapshot.create(copies);
    } catch {
      throw new E('RecoveryRequired');
    }
    let retained = false;
    try {
      try {
        await consentTransaction(store, async (tx) => {
          if (!manifestEqual(lease.manifest(), expected)) {
            throw new executionWorkspaces.WorkspaceError('Conflict');
          }
          await executionWorkspaces.generation.finishIn(tx, generation, predecessor, binding, confirmed);
        });
      } catch {
        throw new E('RecoveryRequired');
      }
      retained = true;
      return { kind: 'Ready', prepared: { binding, lease } };
    } finally {
      if (!retained)
        await lease[Symbol.asyncDispose]();
    }
  } finally {
    await copies[Symbol.asyncDispose]();
  }
}
