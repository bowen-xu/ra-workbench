// Original service/deletion.rs: admission, slot and markers live through durable publication.
import { CatalogError, ConversationDeletionError, validateConversationDeletionRequest, type ConversationDeletionReceipt, type ConversationDeletionRequest, type ConversationDeletionStore } from '@research-assistant/agent-core/conversation';
import { AgentServiceError, type AgentSessionService } from '../service.mts';
import { SessionSlot, type SlotGuard, type SlotHandle } from '../service-slot.mts';
import type { SqliteConversationCatalog } from '../repository/catalog.mts';

class DeletionMarker implements Disposable {
  constructor(readonly service: AgentSessionService, readonly id: string) { }
  [Symbol.dispose](): void {
    this.service.deleting.delete(this.id);
    this.service.batchFenceSlots.delete(this.id);
  }
}
const catalogError = (code: 'InvalidInput' | 'Busy' | 'Unavailable'): ConversationDeletionError => new ConversationDeletionError(new CatalogError(code));
export type BatchDeletionResult = {
  ok: true;
  receipt: ConversationDeletionReceipt;
  cleanupPending: boolean;
} | {
  ok: false;
  error: ConversationDeletionError;
};

export async function deleteConversationsBatch(this: AgentSessionService, catalog: SqliteConversationCatalog, requests: readonly ConversationDeletionRequest[], signal?: AbortSignal): Promise<BatchDeletionResult[]> {
  const ids = new Set<string>(), operations = new Set<string>();
  if (requests.length === 0)
    throw catalogError('InvalidInput');
  for (const request of requests) {
    try {
      validateConversationDeletionRequest(request);
    } catch {
      throw catalogError('InvalidInput');
    }
    if (ids.has(request.conversation_id) || operations.has(request.request_id)) {
      throw catalogError('InvalidInput');
    }
    ids.add(request.conversation_id);
    operations.add(request.request_id);
  }
  const canceled = { value: signal?.aborted ?? false };
  const abort = (): void => {
    canceled.value = true;
  };
  signal?.addEventListener('abort', abort, { once: true });
  // Promise abandonment has no Rust Future Drop; caller AbortSignal is the explicit cancel-on-drop hook.
  const worker = deleteBatchOwned.call(this, catalog, requests, canceled);
  try {
    return await worker;
  } finally {
    canceled.value = true;
    signal?.removeEventListener('abort', abort);
  }
}

async function deleteBatchOwned(this: AgentSessionService, catalog: SqliteConversationCatalog, requests: readonly ConversationDeletionRequest[], canceled: {
  value: boolean;
}): Promise<BatchDeletionResult[]> {
  const results: (BatchDeletionResult | null)[] = requests.map(() => null);
  const markers: DeletionMarker[] = [];
  const reservations: Disposable[] = [];
  const owners: SlotGuard[] = [];
  const handles: SlotHandle[] = [];
  const prepared = [];
  const included: number[] = [];
  const check = (): void => {
    if (canceled.value || this.taskRegistry.isClosing()) {
      throw catalogError('Unavailable');
    }
  };
  try {
    for (const [index, request] of requests.entries()) {
      check();
      const id = request.conversation_id;
      if (this.deleting.has(id)) {
        results[index] = { ok: false, error: catalogError('Busy') };
        continue;
      }
      this.deleting.add(id);
      const marker = new DeletionMarker(this, id);
      let reservation: Disposable | null = null;
      let handle: SlotHandle | null = null;
      let guard: SlotGuard | null = null;
      let retained = false;
      try {
        try {
          reservation = this.taskRegistry.reserveIdleForBatch(id);
        } catch (cause) {
          results[index] = {
            ok: false,
            error: catalogError(['Active', 'Capacity'].includes((cause as {
              kind: string;
            }).kind) ? 'Busy' : 'Unavailable'),
          };
          continue;
        }
        let base = this.sessions.get(id);
        if (!base) {
          base = new SessionSlot();
          this.batchFenceSlots.add(id);
          this.sessions.set(id, base);
        }
        handle = base.retain();
        guard = await handle.lock();
        check();
        const session = guard.owner.value;
        if (session && (session.needsRecovery() || session.projection().activeTurn() !== null)) {
          results[index] = { ok: false, error: catalogError('Busy') };
          continue;
        }
        this.clearOwner(guard.owner);
        try {
          prepared.push(await catalog.prepareBatchDeletion(request));
          included.push(index);
          markers.push(marker);
          reservations.push(reservation);
          owners.push(guard);
          handles.push(handle);
          retained = true;
        } catch (cause) {
          results[index] = { ok: false, error: cause as ConversationDeletionError };
        }
      } finally {
        if (!retained) {
          guard?.release();
          handle?.[Symbol.dispose]();
          reservation?.[Symbol.dispose]();
          marker[Symbol.dispose]();
        }
      }
    }
    if (prepared.length !== 0) {
      check();
      await catalog.publishDeletionBatch(prepared);
      let pending: Set<string> | null = null;
      try {
        try {
          await catalog.collectDeletedWorkspaces();
        } catch { /* Durable tombstone queue remains authoritative. */
          /* Durable tombstone queue remains authoritative. */
        }
        pending = await catalog.pendingDeletedWorkspaceOperations();
      } catch { /* Unknown cleanup requires a retry receipt. */
        /* Unknown cleanup requires a retry receipt. */
      }
      for (const index of included) {
        const request = requests[index]!;
        this.invalidateAcceptedHistory(request.conversation_id);
        await this.invalidateHistorySnapshots(request.conversation_id);
        results[index] = {
          ok: true,
          receipt: { request_id: request.request_id, conversation_id: request.conversation_id },
          cleanupPending: pending === null || pending.has(request.request_id),
        };
      }
      this.notifyDeleted();
    }
    return results.map(result => {
      if (result === null)
        throw catalogError('Unavailable');
      return result;
    });
  } finally {
    for (const owner of owners)
      owner.release();
    for (const handle of handles)
      handle[Symbol.dispose]();
    for (const reservation of reservations)
      reservation[Symbol.dispose]();
    for (const marker of markers)
      marker[Symbol.dispose]();
  }
}

export function deleteConversation(this: AgentSessionService, store: ConversationDeletionStore, request: ConversationDeletionRequest): Promise<ConversationDeletionReceipt> {
  return this.deleteConversationOwned(store, request, null);
}

export function deleteConversationInEpoch(this: AgentSessionService, store: ConversationDeletionStore, request: ConversationDeletionRequest, expected: string): Promise<ConversationDeletionReceipt> {
  if (expected === '00000000-0000-0000-0000-000000000000') {
    throw catalogError('InvalidInput');
  }
  return this.deleteConversationOwned(store, request, expected);
}

export async function deleteConversationOwned(this: AgentSessionService, store: ConversationDeletionStore, request: ConversationDeletionRequest, expected: string | null): Promise<ConversationDeletionReceipt> {
  try {
    validateConversationDeletionRequest(request);
  } catch (cause) {
    if (cause instanceof CatalogError)
      throw new ConversationDeletionError(cause);
    throw cause;
  }
  const id = request.conversation_id;
  if (this.deleting.has(id))
    throw catalogError('Busy');
  this.deleting.add(id);
  // Eager owned job retains marker/guards independently of an IPC receiver's lifetime.
  const worker = (async () => {
    using marker = new DeletionMarker(this, id);
    let reserved;
    try {
      reserved = this.taskRegistry.reserveIdle(id);
    } catch (cause) {
      throw catalogError(['Active', 'Capacity'].includes((cause as {
        kind: string;
      }).kind) ? 'Busy' : 'Unavailable');
    }
    using admission = reserved;
    let retained;
    try {
      retained = this.slot(id, true);
    } catch (cause) {
      throw catalogError(cause instanceof AgentServiceError && ['Active', 'Capacity'].includes(cause.kind) ? 'Busy' : 'Unavailable');
    }
    using slot = retained;
    const guard = await slot.lock();
    try {
      const session = guard.owner.value;
      if (session && (session.needsRecovery() || session.projection().activeTurn() !== null)) {
        throw catalogError('Busy');
      }
      this.clearOwner(guard.owner);
      const receipt = expected === null ? await store.delete(request) : await store.deleteInEpoch(request, expected);
      this.invalidateAcceptedHistory(id);
      await this.invalidateHistorySnapshots(id);
      this.notifyDeleted();
      return receipt;
    } finally {
      guard.release();
    }
  })();
  return worker;
}
