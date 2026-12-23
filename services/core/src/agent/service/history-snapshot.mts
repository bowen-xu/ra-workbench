// Original service/history_snapshot.rs, c54f796: immutable transaction snapshots, bounded cache.
import { randomUUID } from 'node:crypto';
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { HistoryQuery, StoreError, type ConversationId, type HistoryPage } from '@research-assistant/agent-core/conversation';
import { decodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { AsyncMutex } from '../../storage/synchronization.mts';
import type { Database } from '../../data-interface/database.mts';
import { JournalError, readRawHistoryIn } from '../repository/journal.mts';
import type { AgentSessionService } from '../service.mts';

export class HistorySnapshotError extends Error {
  constructor(readonly kind: 'Expired' | 'TooLarge' | 'InvalidCursor' | 'Aborted' | 'Storage', readonly original?: StoreError) {
    super(kind === 'Storage' ? original?.message : `agent_history_snapshot_${{
      Expired: 'expired',
      TooLarge: 'too_large',
      InvalidCursor: 'invalid_cursor',
      Aborted: 'aborted',
    }[kind]}`);
  }
}

export interface FrozenHistoryPage {
  snapshot_id: string;
  page: HistoryPage<AgentEvent>;
}

export interface RawFrozenHistoryPage {
  snapshot_id: string;
  items: readonly JsonValue[];
  durable_count: bigint;
  next_offset: bigint | null;
}

export interface Snapshot {
  token: string;
  conversation: ConversationId;
  epoch: string;
  start: bigint;
  watermark: bigint;
  rawEvents: readonly string[];
  bytes: number;
  created: number;
  prewarmed: boolean;
}

const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const MAX_SNAPSHOT_EVENTS = 65536;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_SNAPSHOTS = 16;
const SNAPSHOT_TTL_MS = 60_000;

export class SnapshotCache {
  readonly snapshots: Snapshot[] = [];
  bytes = 0;
  globalInvalidationSeq = 0;
  private readonly conversationInvalidationSeq = new Map<ConversationId, number>();
  readonly mutex = new AsyncMutex(this);

  invalidationVersion(conversation: ConversationId): readonly [number, number] {
    return [this.globalInvalidationSeq, this.conversationInvalidationSeq.get(conversation) ?? 0];
  }

  hasInvalidatedSince(conversation: ConversationId, version: readonly [number, number]): boolean {
    return this.globalInvalidationSeq !== version[0]
      || (this.conversationInvalidationSeq.get(conversation) ?? 0) !== version[1];
  }

  removeExpired(now: number): void {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      if (now - this.snapshots[i]!.created >= SNAPSHOT_TTL_MS)
        this.snapshots.splice(i, 1);
    }
    this.bytes = this.snapshots.reduce((n, snapshot) => n + snapshot.bytes, 0);
  }

  consumePrewarmedToken(conversation: ConversationId, offset: bigint): string | null {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      const candidate = this.snapshots[i]!;
      if (candidate.prewarmed && candidate.conversation === conversation && candidate.start === offset) {
        candidate.prewarmed = false;
        return candidate.token;
      }
    }
    return null;
  }

  clearPrewarmed(conversation: ConversationId): void {
    for (const snapshot of this.snapshots) {
      if (snapshot.conversation === conversation) {
        snapshot.prewarmed = false;
      }
    }
  }

  private resolveSlice(token: string, query: HistoryQuery): {
    readonly saved: Snapshot;
    readonly slice: readonly string[];
    readonly next_offset: bigint | null;
  } {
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
    const slice = saved.rawEvents.slice(Number(first), Number(first) + query.limit());
    const after = query.offset + BigInt(slice.length);
    return {
      saved,
      slice,
      next_offset: after < saved.watermark ? after : null,
    };
  }

  page(token: string, query: HistoryQuery): FrozenHistoryPage {
    const { saved, slice, next_offset } = this.resolveSlice(token, query);
    const items: AgentEvent[] = [];
    for (const raw of slice) {
      try {
        items.push(decodeAgentEvent(Buffer.from(raw)));
      } catch {
        throw new HistorySnapshotError('Storage', new StoreError('CorruptHistory', { conversation_id: query.conversation_id }));
      }
    }
    return {
      snapshot_id: token,
      page: {
        items,
        durable_count: saved.watermark,
        next_offset,
      },
    };
  }

  pageRaw(token: string, query: HistoryQuery): RawFrozenHistoryPage {
    const { saved, slice, next_offset } = this.resolveSlice(token, query);
    const items: JsonValue[] = [];
    for (const raw of slice) {
      try {
        items.push(decodeJsonValue(Buffer.from(raw)));
      } catch {
        throw new HistorySnapshotError('Storage', new StoreError('CorruptHistory', { conversation_id: query.conversation_id }));
      }
    }
    return {
      snapshot_id: token,
      items,
      durable_count: saved.watermark,
      next_offset,
    };
  }

  insert(snapshot: Snapshot): void {
    while (this.bytes + snapshot.bytes > MAX_CACHE_BYTES || this.snapshots.length >= MAX_CACHE_SNAPSHOTS) {
      const old = this.snapshots.shift();
      if (!old)
        break;
      this.bytes -= old.bytes;
    }
    this.bytes += snapshot.bytes;
    this.snapshots.push(snapshot);
  }

  invalidate(conversation: ConversationId | null): void {
    if (conversation === null) {
      this.globalInvalidationSeq++;
    } else {
      this.conversationInvalidationSeq.set(conversation, (this.conversationInvalidationSeq.get(conversation) ?? 0) + 1);
    }
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      if (conversation === null || this.snapshots[i]!.conversation === conversation) {
        this.snapshots.splice(i, 1);
      }
    }
    this.bytes = this.snapshots.reduce((n, snapshot) => n + snapshot.bytes, 0);
  }
}

async function resolveOrCaptureSnapshot<T>(
  service: AgentSessionService,
  query: HistoryQuery,
  token: string | null,
  readFromCache: (cache: SnapshotCache, resolvedToken: string, query: HistoryQuery) => T,
  signal?: AbortSignal,
): Promise<T | null> {
  const database = service.compactionDb;
  if (database === null || !database.logged()) {
    if (token !== null)
      throw new HistorySnapshotError('Expired');
    return null;
  }

  let versionAtStart: readonly [number, number];
  let now: number;
  {
    const held = await service.historySnapshots.mutex.acquire();
    try {
      const cache = held.value;
      now = performance.now();
      cache.removeExpired(now);
      if (token !== null) {
        return readFromCache(cache, token, query);
      }
      const prewarmedToken = cache.consumePrewarmedToken(query.conversation_id, query.offset);
      if (prewarmedToken !== null) {
        return readFromCache(cache, prewarmedToken, query);
      }
      versionAtStart = cache.invalidationVersion(query.conversation_id);
    } finally {
      held.release();
    }
  }

  // Capture outside historySnapshots.mutex so other conversations are not blocked.
  const saved = await capture(database, query, now, signal);

  {
    const held = await service.historySnapshots.mutex.acquire();
    try {
      const cache = held.value;
      cache.removeExpired(performance.now());
      if (cache.hasInvalidatedSince(query.conversation_id, versionAtStart)) {
        throw new HistorySnapshotError('Expired');
      }
      cache.insert(saved);
      return readFromCache(cache, saved.token, query);
    } finally {
      held.release();
    }
  }
}

export async function readFrozenHistory(this: AgentSessionService, query: HistoryQuery, token: string | null, signal?: AbortSignal): Promise<FrozenHistoryPage | null> {
  return resolveOrCaptureSnapshot(this, query, token, (cache, resolved, q) => cache.page(resolved, q), signal);
}

export async function readRawFrozenHistory(this: AgentSessionService, query: HistoryQuery, token: string | null, signal?: AbortSignal): Promise<RawFrozenHistoryPage | null> {
  return resolveOrCaptureSnapshot(this, query, token, (cache, resolved, q) => cache.pageRaw(resolved, q), signal);
}

export async function prewarmHistorySnapshot(
  this: AgentSessionService,
  conversation: ConversationId,
  epoch: string,
  rawEvents: readonly string[],
  bytes: number,
  watermark: bigint,
  versionAtStart: readonly [number, number],
): Promise<boolean> {
  if (!Number.isSafeInteger(bytes) || bytes > MAX_SNAPSHOT_BYTES || rawEvents.length > MAX_SNAPSHOT_EVENTS) {
    return false;
  }
  const held = await this.historySnapshots.mutex.acquire();
  try {
    const cache = held.value;
    const now = performance.now();
    cache.removeExpired(now);
    if (cache.hasInvalidatedSince(conversation, versionAtStart)) {
      return false;
    }
    cache.clearPrewarmed(conversation);
    cache.insert({
      token: randomUUID(),
      conversation,
      epoch: epoch.toLowerCase(),
      start: 0n,
      watermark,
      rawEvents,
      bytes,
      created: now,
      prewarmed: true,
    });
    return true;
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

export async function capture(database: Database, query: HistoryQuery, created: number, signal?: AbortSignal): Promise<Snapshot> {
  if (signal?.aborted) {
    throw new HistorySnapshotError('Aborted');
  }
  let guard;
  try {
    guard = await database.lock();
  } catch (cause) {
    throw new StoreError('Persistence', { diagnostic: String(cause) });
  }
  try {
    if (signal?.aborted) {
      throw new HistorySnapshotError('Aborted');
    }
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
      const rawEvents: string[] = [];
      let bytes = 0;
      let offset = query.offset;
      let watermark: bigint;
      for (;;) {
        if (signal?.aborted) {
          throw new HistorySnapshotError('Aborted');
        }
        let page;
        try {
          page = await readRawHistoryIn(db, HistoryQuery.new(query.conversation_id, offset, 500));
        } catch (cause) {
          throw new StoreError(cause instanceof JournalError && cause.code === 'NotFound' ? 'NotFound' : cause instanceof JournalError && cause.code === 'Corrupt' ? 'CorruptHistory' : 'Unavailable', { conversation_id: query.conversation_id });
        }
        if (query.offset > page.durable_count) {
          throw new HistorySnapshotError('InvalidCursor');
        }
        for (const item of page.items) {
          bytes += item.bytes;
          if (!Number.isSafeInteger(bytes) || bytes > MAX_SNAPSHOT_BYTES || rawEvents.length >= MAX_SNAPSHOT_EVENTS) {
            throw new HistorySnapshotError('TooLarge');
          }
          rawEvents.push(item.payloadJson);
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
        rawEvents,
        bytes,
        created,
        prewarmed: false,
      };
    } finally {
      if (db.inTransaction)
        await db.exec('ROLLBACK');
    }
  } finally {
    await guard.close();
  }
}
