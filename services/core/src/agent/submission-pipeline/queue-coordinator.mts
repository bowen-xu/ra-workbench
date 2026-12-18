import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import * as inputQueue from '../repository/input-queue.mts';
import { WorkerRetention } from '../repository/catalog/worker-retention.mts';

export interface QueueReadScopeAdapter<Prepared> {
  /** Optional pre-connection scope check (e.g. plugin package `confirmScope` before taking Core's SQLite lock). */
  beforeConnection?(): Promise<Prepared>;
  /** In-transaction binding verification; throws `inputQueue.QueueStorageError` (`'Closed'` vs `'Storage'`). */
  authorizeInTransaction(db: Connection, prepared: Prepared): Promise<void>;
}

/** Shared retained read pipeline for conversation input queues across Workspace and Note scopes. */
export async function readScopedInputQueue<Prepared>(
  store: AppStore,
  conversationId: string,
  adapter: QueueReadScopeAdapter<Prepared>,
  retentionOwner?: WorkerRetention,
): Promise<Awaited<ReturnType<typeof inputQueue.readChecked>>> {
  const ownedStore = store.clone();
  await using retention = retentionOwner ?? new WorkerRetention();
  return retention.spawn(async () => {
    const prepared = adapter.beforeConnection !== undefined
      ? await adapter.beforeConnection()
      : (undefined as Prepared);
    const guard = await ownedStore.connection().catch(() => {
      throw new inputQueue.QueueStorageError('Storage');
    });
    try {
      return await inputQueue.readChecked(guard.raw, conversationId, db =>
        adapter.authorizeInTransaction(db, prepared),
      );
    } finally {
      await guard.close();
    }
  });
}
