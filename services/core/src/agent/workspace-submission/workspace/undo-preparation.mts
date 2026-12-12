// Original independent Undo lifecycle. Discovery/cancellation never resume effects or inspect current files.
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import type { ExecutionWorkspaceRequest } from '../../execution-workspace-capture.mts';
import { LeaseError } from '../../workspace.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, worker, confirmChangeSet } from '../workspace.mts';
import { admit, type Kind } from './undo-admission.mts';
import { readIn } from './undo-checkpoint.mts';
import { staticSnapshot } from './preflight.mts';

export function findLatestProposalUndo(self: WorkspaceSubmissionService, original: ApplicationScope) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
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
        return await undos.findLatestIn(db.raw, original, confirmed);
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
  });
}

export function cancelPendingProposalUndo(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
    const db = await self.store.connection().catch(() => {
      throw new E('Storage');
    });
    try {
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw new E('Storage');
      }
      try {
        await undos.cancelPendingIn(db.raw, original, operation, confirmed);
        const saved = await undos.readIn(db.raw, original, operation, confirmed);
        if (saved === null)
          throw new LeaseError('Conflict');
        try {
          await db.raw.exec('commit');
        } catch {
          throw new E('RecoveryRequired');
        }
        return saved;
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
  });
}

export function deferProposalUndo(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
    const db = await self.store.connection().catch(() => {
      throw new E('Storage');
    });
    try {
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw new E('Storage');
      }
      try {
        let saved = await undos.readIn(db.raw, original, operation, confirmed);
        if (saved === null)
          throw new LeaseError('Conflict');
        if (saved.application.status !== 'applying')
          return saved;
        await undos.requireRecoveryIn(db.raw, original, operation, confirmed);
        saved = await undos.readIn(db.raw, original, operation, confirmed);
        if (saved === null)
          throw new LeaseError('Conflict');
        try {
          await db.raw.exec('commit');
        } catch {
          throw new E('RecoveryRequired');
        }
        return saved;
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
  });
}
export const startProposalUndo = (self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest) => admitStatic(self, original, operation, request, 'Start');
export const prepareProposalUndo = (self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest) => admitStatic(self, original, operation, request, 'Prepare');

async function admitStatic(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string, request: ExecutionWorkspaceRequest, kind: Kind) {
  if (request.resourceId !== original.workspaceResource) {
    throw new LeaseError('Conflict');
  }
  return worker(async () => {
    try {
      return await admit(self.store, original, operation, kind, async (db, root, identity) => {
        let checkpoints;
        try {
          checkpoints = await readIn(db, self.store.workspaceCheckpointSource(), request, []);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        const snapshot = await staticSnapshot(self.store, db, root, identity, request);
        return [snapshot, checkpoints];
      });
    } catch (cause) {
      if (Flow.isStatic(cause, (value): value is E => value instanceof E)) {
        throw cause.intoStatic();
      }
      throw cause;
    }
  });
}

export function readProposalUndo(self: WorkspaceSubmissionService, original: ApplicationScope, operation: string) {
  return worker(async () => {
    const confirmed = await confirmChangeSet(self, original);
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
        return await undos.readIn(db.raw, original, operation, confirmed);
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
  });
}
