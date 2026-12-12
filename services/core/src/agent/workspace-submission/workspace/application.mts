// Durable admission precedes side effects; resume is separate and requires an all-pending original journal.
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { ExecutionWorkspaceRequest, ExecutionWorkspaceSnapshot } from '../../execution-workspace-capture.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope, StoredApplication, ApplicationAdmission } from '../../repository/proposal-applications.mts';
import * as executionWorkspaces from '../../repository/execution-workspaces.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, type ConfirmedWorkspace, confirmChangeSet, confirmChangeSetOf } from '../workspace.mts';
import * as preflight from './preflight.mts';

async function readTransaction<T>(self: WorkspaceSubmissionService, read: (db: Connection) => Promise<T>) {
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
      return await read(db.raw);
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
}

export function findProposalApplication(self: WorkspaceSubmissionService, conversation: string, workspaceResource: string, proposal: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSetOf({ store: self.store }, workspaceResource);
    return readTransaction(self, db => applications.findIn(db, conversation, workspaceResource, proposal, confirmed));
  });
}

export function readProposalApplication(self: WorkspaceSubmissionService, conversation: string, workspaceResource: string, proposal: string, operation: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSetOf({ store: self.store }, workspaceResource);
    return readTransaction(self, db => applications.readIn(db, {
      conversation,
      workspaceResource,
      proposal,
      operation,
    }, confirmed));
  });
}

export async function beginProposalApplication(self: WorkspaceSubmissionService, conversation: string, proposal: string, operation: string, request: ExecutionWorkspaceRequest) {
  return worker(async () => {
    try {
      return await beginWithSnapshot(self.store, conversation, proposal, operation, request.resourceId, (db, root, scope) => preflight.staticSnapshot(self.store, db, root, scope, request));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function resumeProposalApplication(self: WorkspaceSubmissionService, scope: ApplicationScope, request: ExecutionWorkspaceRequest) {
  return worker(async () => {
    try {
      return await resumeWithSnapshot(self.store, scope, request.resourceId, (db, root, identity) => preflight.staticSnapshot(self.store, db, root, identity, request));
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export async function beginWithSnapshot<P>(store: AppStore, conversation: string, proposal: string, operation: string, workspaceResource: string, capture: (db: Connection, root: string, scope: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>): Promise<ApplicationAdmission> {
  let confirmed: ConfirmedWorkspace;
  try {
    confirmed = await confirmChangeSetOf({ store }, workspaceResource);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const content = await store.contentRead().catch(() => {
    throw Flow.original(new E('Storage'));
  });
  try {
    const db = await store.connection().catch(() => {
      throw Flow.original(new E('Storage'));
    });
    let settled = false;
    try {
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw Flow.original(new E('Storage'));
      }
      try {
        try {
          if (await applications.existsIn(db.raw, conversation, workspaceResource, proposal, operation, confirmed)) {
            return { kind: 'Existing', operation };
          }
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        let checked;
        try {
          checked = await preflight.preflightApplicationInWithSnapshot(store, db.raw, conversation, proposal, workspaceResource, capture, confirmed);
        } catch (cause) {
          if (cause instanceof Flow && cause.kind === 'need') {
            let rolledBack = true;
            try {
              await db.raw.exec('rollback');
              rolledBack = !db.raw.inTransaction;
            } catch {
              rolledBack = false;
            }
            settled = true;
            if (!rolledBack) {
              db.requireRecovery();
              throw Flow.original(new E('RecoveryRequired'));
            }
          }
          throw cause;
        }
        let admitted;
        try {
          admitted = await applications.beginWithTargetsIn(db.raw, conversation, workspaceResource, proposal, operation, checked.targets, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        try {
          await db.raw.exec('commit');
          settled = true;
        } catch {
          settled = true;
          throw Flow.original(new E('RecoveryRequired'));
        }
        return admitted;
      } finally {
        if (!settled && db.raw.inTransaction) {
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
}

export async function resumeWithSnapshot<P>(store: AppStore, scope: ApplicationScope, workspaceResource: string, capture: (db: Connection, root: string, identity: WorkspaceIdentity) => Promise<ExecutionWorkspaceSnapshot>): Promise<StoredApplication> {
  let confirmed: ConfirmedWorkspace;
  try {
    confirmed = await confirmChangeSet({ store }, scope);
  } catch (cause) {
    throw Flow.original(E.from(cause));
  }
  const content = await store.contentRead().catch(() => {
    throw Flow.original(new E('Storage'));
  });
  try {
    const db = await store.connection().catch(() => {
      throw Flow.original(new E('Storage'));
    });
    let settled = false;
    try {
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw Flow.original(new E('Storage'));
      }
      try {
        if (workspaceResource !== scope.workspaceResource) {
          throw Flow.original(new E('Binding', new executionWorkspaces.WorkspaceError('Conflict')));
        }
        let saved;
        try {
          saved = await applications.readIn(db.raw, scope, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        if (saved.files.some(file => file.phase !== 'pending')) {
          throw Flow.original(new E('Binding', new executionWorkspaces.WorkspaceError('Conflict')));
        }
        let checked;
        try {
          checked = await preflight.preflightResumeInWithSnapshot(store, db.raw, scope.conversation, scope.proposal, workspaceResource, capture, confirmed);
        } catch (cause) {
          if (cause instanceof Flow && cause.kind === 'need') {
            let rolledBack = true;
            try {
              await db.raw.exec('rollback');
              rolledBack = !db.raw.inTransaction;
            } catch {
              rolledBack = false;
            }
            settled = true;
            if (!rolledBack) {
              db.requireRecovery();
              throw Flow.original(new E('RecoveryRequired'));
            }
          }
          throw cause;
        }
        let resumed;
        try {
          await applications.rebindPendingTargetsIn(db.raw, scope, checked.targets, confirmed);
          await applications.resumeIn(db.raw, scope, confirmed);
          resumed = await applications.readIn(db.raw, scope, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        try {
          await db.raw.exec('commit');
          settled = true;
        } catch {
          settled = true;
          throw Flow.original(new E('RecoveryRequired'));
        }
        return resumed;
      } finally {
        if (!settled && db.raw.inTransaction) {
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
}
