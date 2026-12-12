// App-owned consent. Confirmed settlement applies equally to source pauses and normal errors.
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { AgentSessionService } from '../../service.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import type { Binding } from '../../repository/execution-workspaces.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, manifestEqual, bindingEqual, type PreparedWorkspace } from '../workspace.mts';
import { confirmBoundWorkspace } from '../../workspace-scope.mts';

export function approveNextWorkspace(self: WorkspaceSubmissionService, prepared: PreparedWorkspace, generation: number, predecessor: string) {
  return worker(async () => {
    const confirmed = await confirmBoundWorkspace(self, prepared.binding);
    await consentTransaction(self.store, async (tx) => {
      if ((await prepared.lease.changes()).length !== 0) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      await executionWorkspaces.generation.approveIn(tx, prepared.binding, generation, predecessor, prepared.lease.manifest(), confirmed);
    });
    return prepared;
  });
}

export function approveWorkspace(self: WorkspaceSubmissionService, prepared: PreparedWorkspace) {
  return worker(async () => {
    const scope = await confirmBoundWorkspace(self, prepared.binding);
    await consentTransaction(self.store, async (tx) => {
      const binding = prepared.binding;
      const saved = await executionWorkspaces.read(tx, binding.conversation_id, binding.request_id, scope);
      if (!saved || !bindingEqual(saved[0], binding) || !manifestEqual(prepared.lease.manifest(), saved[1])) {
        throw new executionWorkspaces.WorkspaceError('Conflict');
      }
      await prepared.lease.changes();
      await executionWorkspaces.approveIn(tx, binding, scope);
    });
    return prepared;
  });
}

export function revokeWorkspace(self: WorkspaceSubmissionService, sessions: AgentSessionService, binding: Binding) {
  return worker(async () => {
    const conversation = binding.conversation_id, turn = binding.turn_id;
    let stopAttempted = false;
    let result: {
      Ok: null;
    } | {
      Err: unknown;
    };
    try {
      const stopped = await consentTransaction(self.store, async (tx) => {
        await executionWorkspaces.revokeBindingIn(tx, binding);
        stopAttempted = true;
        try {
          await sessions.processes().stopTurn(conversation, turn);
          return true;
        } catch {
          return false;
        }
      });
      result = stopped ? { Ok: null } : { Err: new E('RecoveryRequired') };
    } catch (cause) {
      result = { Err: cause };
    }
    if (stopAttempted) {
      try {
        await sessions.processes().finishTurn(conversation, turn);
      } catch {
        throw new E('RecoveryRequired');
      }
    }
    if ('Err' in result)
      throw result.Err;
  });
}

export async function consentTransaction<T>(store: AppStore, operation: (tx: Connection) => Promise<T>): Promise<T> {
  try {
    return await consentWithSource(store, async (tx) => {
      try {
        return await operation(tx);
      } catch (cause) {
        throw Flow.original(E.from(cause));
      }
    });
  } catch (cause) {
    if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
      throw cause.intoStatic();
    }
    throw cause;
  }
}

export async function consentWithSource<T, P>(store: AppStore, operation: (tx: Connection) => Promise<T>): Promise<T> {
  const db = await store.connection().catch(() => {
    throw Flow.original(new E('Storage'));
  });
  try {
    try {
      await db.raw.exec('begin immediate');
    } catch {
      throw Flow.original(new E('Storage'));
    }
    let value: T;
    try {
      value = await operation(db.raw);
    } catch (cause) {
      if (!(cause instanceof Flow)) {
        db.requireRecovery();
        throw cause;
      }
      let confirmed = true;
      try {
        await db.raw.exec('rollback');
        confirmed = !db.raw.inTransaction;
      } catch {
        confirmed = false;
      }
      if (confirmed)
        throw cause;
      db.requireRecovery();
      throw Flow.original(new E('RecoveryRequired'));
    }
    let confirmed = true;
    try {
      await db.raw.exec('commit');
      confirmed = !db.raw.inTransaction;
    } catch {
      confirmed = false;
    }
    if (confirmed)
      return value;
    if (db.raw.inTransaction) {
      try {
        await db.raw.exec('rollback');
      } catch { }
    }
    db.requireRecovery();
    throw Flow.original(new E('RecoveryRequired'));
  } finally {
    await db.close();
  }
}
