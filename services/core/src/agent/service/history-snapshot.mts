// Original service/history_snapshot.rs, c54f796: immutable transaction snapshots, bounded cache.
import { randomUUID } from 'node:crypto';
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { HistoryQuery, StoreError, type ConversationId, type HistoryPage } from '@research-assistant/agent-core/conversation';
import { encodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import { AsyncMutex } from '../../storage/synchronization.mts';
import type { Database } from '../../data-interface/database.mts';
import { JournalError, readHistoryIn } from '../repository/journal.mts';
import type { AgentSessionService } from '../service.mts';

export class HistorySnapshotError extends Error {
  constructor(readonly kind: 'Expired' | 'TooLarge' | 'InvalidCursor' | 'Storage', readonly original?: StoreError) {
    super(kind === 'Storage' ? original?.message : `agent_history_snapshot_${{
      Expired: 'expired',
      TooLarge: 'too_large',
      InvalidCursor: 'invalid_cursor',
    }[kind]}`);
  }
}

export interface FrozenHistoryPage {
  snapshot_id: string;
  page: HistoryPage<AgentEvent>;
}

interface Snapshot {
  token: string;
  conversation: ConversationId;
  epoch: string;
  start: bigint;
  watermark: bigint;
  events: AgentEvent[];
  bytes: number;
  created: number;
}

export class SnapshotCache {
  readonly snapshots: Snapshot[] = [];
  bytes = 0;
  readonly mutex = new AsyncMutex(this);
  removeExpired(now: number): void {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      if (now - this.snapshots[i]!.created >= 60000)
        this.snapshots.splice(i, 1);
    }
    this.bytes = this.snapshots.reduce((n, snapshot) => n + snapshot.bytes, 0);
  }
  page(token: string, query: HistoryQuery): FrozenHistoryPage {
    const saved = this.snapshots.find(snapshot => snapshot.token === token);
    if (!saved)
      throw new HistorySnapshotError('Expired');
    if (saved.conversation !== query.conversation_id || query.offset < saved.start || query.offset > saved.watermark || saved.epoch === '00000000-0000-0000-0000-000000000000') {
      throw new HistorySnapshotError('InvalidCursor');
    }
    const first = query.offset - saved.start;
    if (first > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new HistorySnapshotError('InvalidCursor');
    }
    const items = saved.events.slice(Number(first), Number(first) + query.limit()).map(event => event.clone());
    const after = query.offset + BigInt(items.length);
    return {
      snapshot_id: token,
      page: {
        items,
        durable_count: saved.watermark,
        next_offset: after < saved.watermark ? after : null,
      },
    };
  }
  insert(snapshot: Snapshot): void {
    while (this.bytes + snapshot.bytes > 64 * 1024 * 1024 || this.snapshots.length >= 16) {
      const old = this.snapshots.shift();
      if (!old)
        break;
      this.bytes -= old.bytes;
    }
    this.bytes += snapshot.bytes;
    this.snapshots.push(snapshot);
  }
  invalidate(conversation: ConversationId | null): void {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      if (conversation === null || this.snapshots[i]!.conversation === conversation) {
        this.snapshots.splice(i, 1);
      }
    }
    this.bytes = this.snapshots.reduce((n, snapshot) => n + snapshot.bytes, 0);
  }
}

export async function readFrozenHistory(this: AgentSessionService, query: HistoryQuery, token: string | null): Promise<FrozenHistoryPage | null> {
  const database = this.compactionDb;
  if (database === null || !database.logged()) {
    if (token !== null)
      throw new HistorySnapshotError('Expired');
    return null;
  }
  // Cache guard remains held through capture/insert, closing delete-between-read-and-cache.
  const held = await this.historySnapshots.mutex.acquire();
  try {
    const cache = held.value, now = performance.now();
    cache.removeExpired(now);
    if (token !== null)
      return cache.page(token, query);
    const saved = await capture(database, query, now);
    cache.insert(saved);
    return cache.page(saved.token, query);
  } finally {
    held.release();
  }
}

export async function invalidateHistorySnapshots(this: AgentSessionService, conversation: ConversationId | null): Promise<void> {
  const held = await this.historySnapshots.mutex.acquire();
  try {
    held.value.invalidate(conversation);
  } finally {
    held.release();
  }
}

export async function capture(database: Database, query: HistoryQuery, created: number): Promise<Snapshot> {
  let guard;
  try {
    guard = await database.lock();
  } catch (cause) {
    throw new StoreError('Persistence', { diagnostic: String(cause) });
  }
  try {
    const db = guard.raw;
    await db.exec('BEGIN DEFERRED');
    try {
      const row = await db.get('select epoch from data_runtime_state where singleton=1');
      let epoch: string;
      try {
        epoch = stringifyUuid(parseUuid(String(row?.epoch)));
      } catch {
        throw new StoreError('CorruptHistory');
      }
      const events: AgentEvent[] = [];
      let bytes = 0;
      let offset = query.offset;
      let watermark: bigint;
      for (;;) {
        let page;
        try {
          page = await readHistoryIn(db, HistoryQuery.new(query.conversation_id, offset, 500));
        } catch (cause) {
          throw new StoreError(cause instanceof JournalError && cause.code === 'NotFound' ? 'NotFound' : cause instanceof JournalError && cause.code === 'Corrupt' ? 'CorruptHistory' : 'Unavailable', { conversation_id: query.conversation_id });
        }
        if (query.offset > page.durable_count) {
          throw new HistorySnapshotError('InvalidCursor');
        }
        for (const item of page.items) {
          try {
            bytes += encodeAgentEvent(item).length;
          } catch {
            throw new StoreError('CorruptHistory');
          }
          if (!Number.isSafeInteger(bytes) || bytes > 32 * 1024 * 1024 || events.length >= 65536) {
            throw new HistorySnapshotError('TooLarge');
          }
          events.push(item);
        }
        if (page.next_offset !== null) {
          offset = page.next_offset;
        } else {
          watermark = page.durable_count;
          break;
        }
      }
      return {
        token: randomUUID(),
        conversation: query.conversation_id,
        epoch: epoch.toLowerCase(),
        start: query.offset,
        watermark,
        events,
        bytes,
        created,
      };
    } finally {
      if (db.inTransaction)
        await db.exec('ROLLBACK');
    }
  } finally {
    await guard.close();
  }
}
