// Original durable Undo prepare/start/resume transactions with request-local source pause.
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { LeaseError } from '../../workspace.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as E, type ConfirmedWorkspace, confirmChangeSet } from '../workspace.mts';
import { previewWithCapture } from './undo-preview.mts';
import { preflightWithCapture, type UndoPreflightSnapshot } from './undo-resume.mts';
import type { UndoCheckpointVersion } from './undo-checkpoint.mts';

export type Kind = 'Prepare' | 'Start' | 'Resume';

export interface Admission {
  original: ApplicationScope;
  operation: string;
  kind: Kind;
  checkpoints: readonly UndoCheckpointVersion[];
}

export async function admit<P>(store: AppStore, original: ApplicationScope, operation: string, kind: Kind, capture: (db: Connection, root: string, identity: WorkspaceIdentity) => Promise<UndoPreflightSnapshot>) {
  let confirmed: ConfirmedWorkspace;
  try {
    confirmed = await confirmChangeSet({ store }, original);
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
    try {
      try {
        await db.raw.exec('begin immediate');
      } catch {
        throw Flow.original(new E('Storage'));
      }
      try {
        let saved;
        try {
          saved = await undos.readIn(db.raw, original, operation, confirmed);
        } catch (cause) {
          throw Flow.original(E.from(cause));
        }
        if (saved !== null && (kind === 'Prepare' || kind === 'Start' && saved.application.status !== 'prepared' || kind === 'Resume' && saved.application.status !== 'recovery_required')) {
          return saved;
        }
        try {
          if (kind === 'Prepare') {
            const changes = await previewWithCapture(store, db.raw, original, original.workspaceResource, async (db, root, identity) => (await capture(db, root, identity))[0], confirmed);
            saved = await undos.beginIn(db.raw, original, operation, changes, confirmed);
          } else {
            if (saved === null)
              throw new LeaseError('Conflict');
            await preflightWithCapture(store, db.raw, original, saved, capture, confirmed);
            await (kind === 'Start' ? undos.startIn : undos.resumeIn)(db.raw, original, operation, confirmed);
            saved = await undos.readIn(db.raw, original, operation, confirmed);
            if (saved === null)
              throw new LeaseError('Conflict');
          }
        } catch (cause) {
          if (cause instanceof Flow) {
            if (cause.kind === 'need') {
              let rolledBack;
              try {
                await db.raw.exec('rollback');
                rolledBack = !db.raw.inTransaction;
              } catch {
                rolledBack = false;
              }
              if (!rolledBack) {
                db.requireRecovery();
                throw Flow.original(new E('RecoveryRequired'));
              }
            }
            throw cause;
          }
          throw Flow.original(E.from(cause));
        }
        try {
          await db.raw.exec('commit');
        } catch {
          throw Flow.original(new E('RecoveryRequired'));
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
  } finally {
    content.release();
  }
}
