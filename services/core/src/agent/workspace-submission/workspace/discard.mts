// Only AgentSessionService's idle gate invokes this retained two-phase discard owner.
import { createHash } from 'node:crypto';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import type { AppStore } from '../../../storage/index.mts';
import type { WorkspaceSubmissionService } from '../../workspace-submission.mts';
import * as journal from '../../repository/execution-workspaces/discard.mts';
import { LeaseError, type WorkspaceLease } from '../../workspace.mts';
import { FileChangeSerde, type FileChange } from '@research-assistant/agent-core/workspace';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { OwnedTask } from '../../../runtime-plugins/native/owned-task.mts';
import { Error as E, open, manifestEqual } from '../workspace.mts';

const ChangesSerde = defineSerde<readonly FileChange[]>({ kind: 'array', item: FileChangeSerde.shape });

export async function execute(writing: WorkspaceSubmissionService, request: journal.Request) {
  request.validate();
  const task = new OwnedTask(async () => {
    try {
      await run(writing.store, request);
      return { Ok: null } as const;
    } catch (cause) {
      try {
        return { Err: E.from(cause) } as const;
      } catch {
        throw cause;
      }
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw new E('RecoveryRequired');
  }
  if ('Err' in result)
    throw result.Err;
}

async function run(store: AppStore, request: journal.Request) {
  let db: DatabaseGuard | null = await store.connection().catch(() => {
    throw new E('Storage');
  });
  let copies;
  let held: {
    lease: WorkspaceLease;
    changes: FileChange[];
  } | null = null;
  try {
    try {
      await db.raw.exec('begin immediate');
    } catch {
      throw new E('Storage');
    }
    const saved = await journal.read(db.raw, request);
    const baseline = saved === 'Complete' ? null : await journal.baseline(db.raw, request);
    copies = await open(store);
    const identity = request.identity();
    const files = await copies.discardState(identity);
    if (saved === 'Complete') {
      if (files !== 'Complete')
        throw new E('RecoveryRequired');
      await copies.discard(identity);
      await journal.completeIn(db.raw, request);
      return;
    }
    if (saved === null && files !== null)
      throw new E('RecoveryRequired');
    if (baseline === null)
      throw new E('RecoveryRequired');
    if (files === null) {
      const lease = await copies.restore(identity);
      let retained = false;
      try {
        if (!manifestEqual(lease.manifest(), baseline))
          throw new LeaseError('Conflict');
        const changes = await lease.changes();
        const hash = createHash('sha256').update(ChangesSerde.encode(changes)).digest('hex');
        if (hash !== request.inventory_hash)
          throw new LeaseError('Conflict');
        held = { lease, changes };
        retained = true;
      } finally {
        if (!retained)
          await lease[Symbol.asyncDispose]();
      }
    }
    await journal.beginIn(db.raw, request);
    try {
      await db.raw.exec('commit');
    } catch {
      throw new E('RecoveryRequired');
    }
    await db.close();
    db = null;
    if (held)
      await held.lease.prepareDiscard(held.changes);
    await copies.discard(identity);
    db = await store.connection().catch(() => {
      throw new E('RecoveryRequired');
    });
    try {
      await db.raw.exec('begin immediate');
    } catch {
      throw new E('RecoveryRequired');
    }
    await journal.completeIn(db.raw, request);
    try {
      await db.raw.exec('commit');
    } catch {
      throw new E('RecoveryRequired');
    }
  } finally {
    if (db) {
      if (db.raw.inTransaction) {
        try {
          await db.raw.exec('rollback');
        } catch { }
      }
      await db.close();
    }
    await held?.lease[Symbol.asyncDispose]();
    await copies?.[Symbol.asyncDispose]();
  }
}
