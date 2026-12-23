import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original agent/repository/journal.rs, c54f796. Caller owns SQL serialization and writer lease.
import { createHash } from 'node:crypto';
import { AgentEvent, decodeAgentEvent, encodeAgentEvent } from '@research-assistant/agent-core/protocol';
import type { ConversationId, HistoryPage, HistoryQuery } from '@research-assistant/agent-core/conversation';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { toI64 } from '@research-assistant/workbench-backend-sdk/integers';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import * as inputQueue from './input-queue.mts';
import * as queuedCompaction from './input-queue/queued-compaction.mts';
import * as catalog from './catalog.mts';
import * as contextWindows from './context-windows.mts';

const MESSAGES = {
  NotFound: 'conversation not found',
  AlreadyExists: 'conversation already exists',
  RevisionConflict: 'journal revision conflict',
  Archived: 'archived conversation rejects new event batches',
  LegacyMigrationIncomplete: 'agent_legacy_migration_incomplete: pending legacy import blocks new turn admission',
  BatchConflict: 'batch identity reused with different content',
  InvalidInput: 'invalid journal input',
  Unavailable: 'journal storage unavailable',
  Corrupt: 'journal content is corrupt or unsupported',
} as const;

export class JournalError extends Error {
  constructor(readonly code: keyof typeof MESSAGES, cause?: unknown) {
    super(MESSAGES[code], cause === undefined ? undefined : { cause });
    this.name = 'JournalError';
  }
}
/** Reifies the original Rust Item: Serialize + DeserializeOwned dictionary. Production uses the unique AgentEvent codec. */
export interface JournalCodec<Item> {
  encode(value: Item): Uint8Array;
  decode(value: Uint8Array): Item;
}
export const agentEventCodec: JournalCodec<AgentEvent> = { encode: encodeAgentEvent, decode: decodeAgentEvent };
export const jsonValueCodec: JournalCodec<JsonValue> = { encode: encodeCanonicalJsonValue, decode: decodeJsonValue };
const defaultCodec = <Item,>(): JournalCodec<Item> => agentEventCodec as unknown as JournalCodec<Item>;
const unavailable = (cause: unknown): JournalError => cause instanceof JournalError ? cause : new JournalError('Unavailable', cause);

export function integer(value: unknown): bigint {
  if (typeof value !== 'number' && typeof value !== 'bigint') {
    throw new JournalError('Unavailable');
  }
  try {
    return toI64(value);
  } catch {
    throw new JournalError('Unavailable');
  }
}

function text(value: unknown): string {
  if (typeof value !== 'string')
    throw new JournalError('Unavailable');
  return value;
}

async function transaction<T>(db: Connection, mode: 'IMMEDIATE' | 'DEFERRED', commit: boolean, operation: () => Promise<T>): Promise<T> {
  await db.exec(`BEGIN ${mode}`);
  try {
    const value = await operation();
    if (commit)
      await db.exec('COMMIT');
    return value;
  } finally {
    if (db.inTransaction) {
      try {
        await db.exec('ROLLBACK');
      } catch { /* Original Transaction Drop rollback is best effort. */
        /* Original Transaction Drop rollback is best effort. */
      }
    }
  }
}

export async function createConversation(db: Connection, id: ConversationId, title: string): Promise<void> {
  title = rustTrim(title);
  if (title === '' || [...title].length > 180) {
    throw new JournalError('InvalidInput');
  }
  try {
    await transaction(db, 'IMMEDIATE', true, async () => {
      if (integer((await db.get('select exists(select 1 from agent_conversations where id = ?1) as present', [id]))?.present) !== 0n) {
        throw new JournalError('AlreadyExists');
      }
      await db.run('insert into agent_conversations (id, title) values (?1, ?2)', [id, title]);
    });
  } catch (cause) {
    throw unavailable(cause);
  }
}

export interface JournalWrite<Item> {
  readonly id: ConversationId;
  readonly batchId: string;
  readonly expectedCount: bigint;
  readonly items: readonly Item[];
  readonly newTitle: string | null;
  readonly frozenAt: string | null;
}

export async function appendBatch<Item = AgentEvent>(db: Connection, id: ConversationId, batchId: string, expected: bigint, items: readonly Item[], codec = defaultCodec<Item>()): Promise<bigint> {
  return writeBatch(db, id, batchId, expected, items, null, codec);
}

export async function writeBatch<Item = AgentEvent>(db: Connection, id: ConversationId, batchId: string, expected: bigint, items: readonly Item[], title: string | null, codec = defaultCodec<Item>()): Promise<bigint> {
  try {
    return await transaction(db, 'IMMEDIATE', true, () => writeBatchInTx(db, {
      id,
      batchId,
      expectedCount: expected,
      items,
      newTitle: title,
      frozenAt: null,
    }, async () => { }, codec));
  } catch (cause) {
    throw unavailable(cause);
  }
}

function encoded<Item>(items: readonly Item[], codec: JournalCodec<Item>): string[] {
  try {
    return items.map(item => new TextDecoder().decode(codec.encode(item)));
  } catch {
    throw new JournalError('InvalidInput');
  }
}

function hashPayloads(payloads: readonly string[]): string {
  const digest = createHash('sha256');
  for (const payload of payloads) {
    const bytes = Buffer.from(payload), length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(bytes.length));
    digest.update(length);
    digest.update(bytes);
  }
  return digest.digest('hex');
}

export function payloadHash<Item = AgentEvent>(items: readonly Item[], codec = defaultCodec<Item>()): string {
  return hashPayloads(encoded(items, codec));
}

function jsonField(value: JsonValue, key: string): JsonValue | undefined {
  return isJsonObject(value) ? value[key] : undefined;
}

export async function writeBatchInTx<Item = AgentEvent>(db: Connection, write: JournalWrite<Item>, beforeInsert: (db: Connection, ordinal: bigint, item: Item) => Promise<void> = async () => { }, codec = defaultCodec<Item>()): Promise<bigint> {
  const { id, batchId, expectedCount, items, newTitle, frozenAt } = write;
  if (items.length === 0 && newTitle === null || items.length > 500 || newTitle !== null && (rustTrim(newTitle) === '' || [...newTitle].length > 180 || expectedCount !== 0n)) {
    throw new JournalError('InvalidInput');
  }
  if (expectedCount < 0n || expectedCount > 0x7fffffffffffffffn || expectedCount + BigInt(items.length) > 0x7fffffffffffffffn) {
    throw new JournalError('InvalidInput');
  }
  const result = expectedCount + BigInt(items.length);
  const payloads = encoded(items, codec);
  const hash = hashPayloads(payloads);
  try {
    if (newTitle !== null) {
      if (integer((await db.get('select exists(select 1 from agent_conversations where id = ?1) as present', [id]))?.present) !== 0n) {
        throw new JournalError('AlreadyExists');
      }
      if (frozenAt !== null) {
        await db.run('insert into agent_conversations (id,title,created_at,updated_at) values (?1,?2,?3,?3)', [id, rustTrim(newTitle), frozenAt]);
      } else {
        await db.run('insert into agent_conversations (id, title) values (?1, ?2)', [id, rustTrim(newTitle)]);
      }
    }
    const previous = await db.get('select expected_count, result_count, payload_hash from agent_journal_batches\n         where conversation_id = ?1 and batch_id = ?2', [id, batchId]);
    if (previous !== undefined) {
      if (integer(previous.expected_count) === expectedCount && integer(previous.result_count) === result && text(previous.payload_hash) === hash) {
        return result;
      }
      throw new JournalError('BatchConflict');
    }
    const current = await db.get('select durable_count, archived from agent_conversations where id = ?1', [id]);
    if (current === undefined)
      throw new JournalError('NotFound');
    if (integer(current.archived) !== 0n)
      throw new JournalError('Archived');
    if (integer(current.durable_count) !== expectedCount) {
      throw new JournalError('RevisionConflict');
    }
    for (const payload of payloads) {
      let value: JsonValue;
      try {
        value = decodeJsonValue(Buffer.from(payload));
      } catch {
        throw new JournalError('InvalidInput');
      }
      const type = jsonField(jsonField(value, 'payload') ?? null, 'type');
      if (type === 'turnStarted' || type === 'conversationRolledBack') {
        let event: AgentEvent;
        try {
          event = decodeAgentEvent(payload);
        } catch {
          throw new JournalError('InvalidInput');
        }
        if (event.conversationId() !== id)
          throw new JournalError('InvalidInput');
        if (type === 'conversationRolledBack' && (payloads.length !== 1 || newTitle !== null || event.seq() !== expectedCount + 1n)) {
          throw new JournalError('InvalidInput');
        }
        await validateAuthority(db, event);
        if (type === 'conversationRolledBack') {
          await contextWindows.rollbackIn(db, event);
          try {
            await inputQueue.pauseForHistoryRewriteIn(db, event.conversationId());
          } catch (cause) {
            throw queueError(cause);
          }
        }
      }
    }
    for (const [index, payload] of payloads.entries()) {
      const item = items[index];
      if (item === undefined)
        throw new JournalError('InvalidInput');
      await beforeInsert(db, expectedCount + BigInt(index), item);
      await db.run('insert into agent_items (conversation_id, ordinal, schema_version, payload_json)\n             values (?1, ?2, 1, ?3)', [id, expectedCount + BigInt(index), payload]);
    }
    if (items.length !== 0) {
      await db.run('insert into agent_journal_batches\n         (conversation_id, batch_id, expected_count, result_count, payload_hash)\n         values (?1, ?2, ?3, ?4, ?5)', [id, batchId, expectedCount, result, hash]);
    }
    if (frozenAt !== null) {
      await db.run('update agent_conversations set durable_count=?2,updated_at=?3 where id=?1', [id, result, frozenAt]);
    } else {
      await db.run("update agent_conversations set durable_count = ?2,\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1", [id, result]);
    }
    return result;
  } catch (cause) {
    throw unavailable(cause);
  }
}

function code(cause: unknown): string {
  return typeof cause === 'object' && cause !== null && 'code' in cause ? String(cause.code) : '';
}

function queueError(cause: unknown): JournalError {
  const value = code(cause);
  return new JournalError(value === 'Storage' ? 'Unavailable' : value === 'Corrupt' ? 'Corrupt' : 'InvalidInput');
}

export async function validateAuthority(db: Connection, event: AgentEvent): Promise<void> {
  const payload = event.payload();
  if (payload.type === 'turnStarted' && payload.taskKind === 'compact') {
    try {
      await queuedCompaction.requireStartableIn(db, event.conversationId(), event.requestId());
    } catch (cause) {
      const error = cause as {
        kind?: string;
        original?: unknown;
      };
      const domain = code(error.original);
      throw new JournalError(error.kind === 'Sql' || domain === 'Unavailable' ? 'Unavailable' : domain === 'Corrupt' ? 'Corrupt' : 'InvalidInput');
    }
  } else if (payload.type === 'turnStarted') {
    try {
      await inputQueue.requireStartableIn(db, event.conversationId(), event.requestId());
    } catch (cause) {
      throw queueError(cause);
    }
  } else if (payload.type === 'conversationRolledBack') {
    try {
      await catalog.recheckRollbackAuthorityIn(db, event.conversationId(), event.requestId());
    } catch (cause) {
      throw new JournalError(code(cause) === 'Corrupt' ? 'Corrupt' : code(cause) === 'Unavailable' ? 'Unavailable' : 'InvalidInput');
    }
  }
}

export async function readHistory<Item = AgentEvent>(db: Connection, query: HistoryQuery, codec = defaultCodec<Item>()): Promise<HistoryPage<Item>> {
  try {
    return await transaction(db, 'DEFERRED', false, () => readHistoryIn(db, query, codec));
  } catch (cause) {
    throw unavailable(cause);
  }
}

export interface RawHistoryItem {
  readonly ordinal: bigint;
  readonly payloadJson: string;
  readonly bytes: number;
}

export interface RawHistoryPage {
  readonly items: readonly RawHistoryItem[];
  readonly next_offset: bigint | null;
  readonly durable_count: bigint;
}

export async function readRawHistoryIn(db: Connection, query: HistoryQuery): Promise<RawHistoryPage> {
  if (query.offset < 0n || query.offset > 0x7fffffffffffffffn) {
    throw new JournalError('InvalidInput');
  }
  try {
    const id = query.conversation_id;
    const row = await db.get('select durable_count from agent_conversations where id = ?1', [id]);
    if (row === undefined)
      throw new JournalError('NotFound');
    const count = integer(row.durable_count);
    const rows = await db.all('select ordinal, schema_version, payload_json from agent_items\n         where conversation_id = ?1 and ordinal >= ?2 order by ordinal limit ?3', [id, query.offset, query.limit()]);
    const items: RawHistoryItem[] = [];
    for (const row of rows) {
      const ordinal = integer(row.ordinal);
      if (integer(row.schema_version) !== 1n || ordinal !== query.offset + BigInt(items.length) || ordinal >= count) {
        throw new JournalError('Corrupt');
      }
      const payloadJson = text(row.payload_json);
      items.push({
        ordinal,
        payloadJson,
        bytes: Buffer.byteLength(payloadJson, 'utf8'),
      });
    }
    const remaining = count - query.offset;
    const expected = remaining < 0n ? 0n : remaining > BigInt(query.limit()) ? BigInt(query.limit()) : remaining;
    if (BigInt(items.length) !== expected)
      throw new JournalError('Corrupt');
    const next = query.offset + BigInt(items.length);
    return {
      items,
      next_offset: next < BigInt.asUintN(64, count) ? next : null,
      durable_count: BigInt.asUintN(64, count),
    };
  } catch (cause) {
    throw unavailable(cause);
  }
}

export async function readHistoryIn<Item = AgentEvent>(db: Connection, query: HistoryQuery, codec = defaultCodec<Item>()): Promise<HistoryPage<Item>> {
  if (query.offset < 0n || query.offset > 0x7fffffffffffffffn) {
    throw new JournalError('InvalidInput');
  }
  try {
    const id = query.conversation_id;
    const row = await db.get('select durable_count from agent_conversations where id = ?1', [id]);
    if (row === undefined)
      throw new JournalError('NotFound');
    const count = integer(row.durable_count);
    const rows = await db.all('select ordinal, schema_version, payload_json from agent_items\n         where conversation_id = ?1 and ordinal >= ?2 order by ordinal limit ?3', [id, query.offset, query.limit()]);
    const items: Item[] = [];
    for (const row of rows) {
      const ordinal = integer(row.ordinal);
      if (integer(row.schema_version) !== 1n || ordinal !== query.offset + BigInt(items.length) || ordinal >= count) {
        throw new JournalError('Corrupt');
      }
      try {
        items.push(codec.decode(Buffer.from(text(row.payload_json))));
      } catch {
        throw new JournalError('Corrupt');
      }
    }
    const remaining = count - query.offset;
    const expected = remaining < 0n ? 0n : remaining > BigInt(query.limit()) ? BigInt(query.limit()) : remaining;
    if (BigInt(items.length) !== expected)
      throw new JournalError('Corrupt');
    const next = query.offset + BigInt(items.length);
    return {
      items,
      next_offset: next < BigInt.asUintN(64, count) ? next : null,
      durable_count: BigInt.asUintN(64, count),
    };
  } catch (cause) {
    throw unavailable(cause);
  }
}

export interface ConversationTailSummary {
  readonly durableCount: bigint;
  readonly lastEventType: string | null;
}

/**
 * O(1) tail inspection for cold `openWatermark`: reads only `durable_count` and the final
 * journal record's payload type without scanning history.
 */
export async function readConversationTailSummaryIn(
  db: Connection,
  conversationId: ConversationId,
): Promise<ConversationTailSummary> {
  try {
    const row = await db.get('select durable_count from agent_conversations where id = ?1', [conversationId]);
    if (row === undefined) {
      throw new JournalError('NotFound');
    }
    const count = integer(row.durable_count);
    if (count === 0n) {
      return { durableCount: 0n, lastEventType: null };
    }
    const tail = await db.get(
      `select schema_version, json_extract(payload_json, '$.payload.type') as event_type
       from agent_journal_records
       where conversation_id = ?1 and ordinal = ?2`,
      [conversationId, count - 1n],
    );
    if (tail === undefined || integer(tail.schema_version) !== 1n) {
      throw new JournalError('Corrupt');
    }
    return {
      durableCount: BigInt.asUintN(64, count),
      lastEventType: typeof tail.event_type === 'string' ? tail.event_type : null,
    };
  } catch (cause) {
    throw unavailable(cause);
  }
}

export interface IndexedTurnSpan {
  readonly turnId: string;
  readonly startOrdinal: bigint;
  readonly endOrdinal: bigint;
  readonly finished: boolean;
  readonly hasUserMessage: boolean;
}

export interface ConversationTurnIndex {
  readonly durableCount: bigint;
  readonly visibleTurns: readonly IndexedTurnSpan[];
  readonly rolledBackTurnIds: readonly string[];
  readonly rolledBackItemIds: readonly string[];
  readonly activeTurnId: string | null;
}

/**
 * Builds the authoritative post-rollback visible turn index directly from `agent_journal_records`,
 * bypassing `agent_items` VIEW and skipping all text/reasoning slice rows.
 */
export async function readTurnIndexIn(
  db: Connection,
  conversationId: ConversationId,
): Promise<ConversationTurnIndex> {
  try {
    const convRow = await db.get('select durable_count from agent_conversations where id = ?1', [conversationId]);
    if (convRow === undefined) {
      throw new JournalError('NotFound');
    }
    const count = integer(convRow.durable_count);
    if (count === 0n) {
      return {
        durableCount: 0n,
        visibleTurns: [],
        rolledBackTurnIds: [],
        rolledBackItemIds: [],
        activeTurnId: null,
      };
    }

    const rows = await db.all(
      `select
         ordinal,
         schema_version,
         json_extract(payload_json, '$.payload.type') as event_type,
         json_extract(payload_json, '$.payload.turnId') as turn_id,
         json_extract(payload_json, '$.payload.userTurns') as user_turns,
         json_extract(payload_json, '$.payload.kind.type') as kind_type
       from agent_journal_records
       where conversation_id = ?1
         and ordinal < ?2
         and (
           json_extract(payload_json, '$.payload.type') in ('turnStarted', 'turnFinished', 'conversationRolledBack')
           or (
             json_extract(payload_json, '$.payload.type') in ('itemStarted', 'itemAccepted', 'storedItemAccepted')
             and json_extract(payload_json, '$.payload.kind.type') = 'userMessage'
           )
         )
       order by ordinal`,
      [conversationId, count],
    );

    const visible: Array<{
      turnId: string;
      startOrdinal: bigint;
      endOrdinal: bigint;
      finished: boolean;
      hasUserMessage: boolean;
    }> = [];
    const rolledBackTurnIds = new Set<string>();
    const rolledBackSpans: Array<{ readonly start: bigint; readonly end: bigint }> = [];

    for (const row of rows) {
      if (integer(row.schema_version) !== 1n) {
        throw new JournalError('Corrupt');
      }
      const ordinal = integer(row.ordinal);
      const eventType = typeof row.event_type === 'string' ? row.event_type : '';
      const turnId = typeof row.turn_id === 'string' ? row.turn_id.toLowerCase() : '';
      if (eventType === 'turnStarted') {
        if (!turnId) {
          throw new JournalError('Corrupt');
        }
        visible.push({
          turnId,
          startOrdinal: ordinal,
          endOrdinal: ordinal,
          finished: false,
          hasUserMessage: false,
        });
      } else if (eventType === 'turnFinished') {
        const current = visible.at(-1);
        if (current === undefined || current.turnId !== turnId) {
          throw new JournalError('Corrupt');
        }
        current.endOrdinal = ordinal;
        current.finished = true;
      } else if (eventType === 'itemStarted' || eventType === 'itemAccepted' || eventType === 'storedItemAccepted') {
        const current = visible.at(-1);
        if (current !== undefined && current.turnId === turnId && row.kind_type === 'userMessage') {
          current.hasUserMessage = true;
          if (ordinal > current.endOrdinal) {
            current.endOrdinal = ordinal;
          }
        }
      } else if (eventType === 'conversationRolledBack') {
        const userTurns = Number(row.user_turns);
        if (!Number.isInteger(userTurns) || userTurns <= 0) {
          throw new JournalError('Corrupt');
        }
        let remaining = userTurns;
        let cut = -1;
        for (let i = visible.length - 1; i >= 0; i--) {
          if (visible[i]!.hasUserMessage) {
            remaining--;
            if (remaining === 0) {
              cut = i;
              break;
            }
          }
        }
        if (cut < 0) {
          throw new JournalError('Corrupt');
        }
        const removed = visible.splice(cut);
        for (const span of removed) {
          rolledBackTurnIds.add(span.turnId);
          rolledBackSpans.push({ start: span.startOrdinal, end: ordinal - 1n });
        }
      }
    }

    // If the final visible turn has not finished yet, extend its endOrdinal to the latest durable record.
    const lastVisible = visible.at(-1);
    if (lastVisible !== undefined && !lastVisible.finished) {
      lastVisible.endOrdinal = count - 1n;
    }

    // Collect rolled-back item IDs from removed ordinal spans (only runs when rollbacks exist).
    const rolledBackItemIds = new Set<string>();
    for (const span of rolledBackSpans) {
      if (span.end < span.start) continue;
      const itemRows = await db.all(
        `select distinct json_extract(payload_json, '$.payload.itemId') as item_id
         from agent_journal_records
         where conversation_id = ?1
           and ordinal >= ?2
           and ordinal <= ?3
           and json_type(payload_json, '$.payload.itemId') = 'text'`,
        [conversationId, span.start, span.end],
      );
      for (const itemRow of itemRows) {
        if (typeof itemRow.item_id === 'string' && itemRow.item_id.length > 0) {
          rolledBackItemIds.add(itemRow.item_id.toLowerCase());
        }
      }
    }

    const activeTurnId = lastVisible !== undefined && !lastVisible.finished ? lastVisible.turnId : null;
    return {
      durableCount: BigInt.asUintN(64, count),
      visibleTurns: visible,
      rolledBackTurnIds: [...rolledBackTurnIds],
      rolledBackItemIds: [...rolledBackItemIds],
      activeTurnId,
    };
  } catch (cause) {
    throw unavailable(cause);
  }
}

/**
 * Resolves the turnId owning a specific itemId within a conversation (for search/source jumps).
 */
export async function findTurnIdForItemIn(
  db: Connection,
  conversationId: ConversationId,
  itemId: string,
): Promise<string | null> {
  try {
    const normalized = itemId.toLowerCase();
    const messageRow = await db.get(
      `select turn_id from agent_messages where conversation_id = ?1 and lower(item_id) = ?2 limit 1`,
      [conversationId, normalized],
    );
    if (typeof messageRow?.turn_id === 'string' && messageRow.turn_id.length > 0) {
      return messageRow.turn_id.toLowerCase();
    }
    const recordRow = await db.get(
      `select json_extract(payload_json, '$.payload.turnId') as turn_id
       from agent_journal_records
       where conversation_id = ?1
         and lower(json_extract(payload_json, '$.payload.itemId')) = ?2
       order by ordinal
       limit 1`,
      [conversationId, normalized],
    );
    return typeof recordRow?.turn_id === 'string' && recordRow.turn_id.length > 0
      ? recordRow.turn_id.toLowerCase()
      : null;
  } catch (cause) {
    throw unavailable(cause);
  }
}

export interface CompressedTurnRangeEvents {
  readonly events: readonly AgentEvent[];
  /** Complete text bodies for `agent_messages` rows whose `storedTextSlice` events were skipped. */
  readonly completedTextBodies: ReadonlyMap<string, string>;
}

/**
 * Reads journal events within `[startOrdinal, endOrdinal]` while skipping `storedTextSlice`
 * rows for completed non-reasoning messages and returning their assembled `agent_messages.body`
 * directly.
 */
export async function readCompressedTurnRangeEventsIn(
  db: Connection,
  conversationId: ConversationId,
  startOrdinal: bigint,
  endOrdinal: bigint,
): Promise<CompressedTurnRangeEvents> {
  if (endOrdinal < startOrdinal) {
    return { events: [], completedTextBodies: new Map() };
  }
  try {
    const completedTextBodies = new Map<string, string>();
    const messageRows = await db.all(
      `select item_id, body
       from agent_messages
       where conversation_id = ?1
         and completed = 1
         and role <> 'reasoningSummary'
         and last_ordinal >= ?2
         and start_ordinal <= ?3`,
      [conversationId, startOrdinal, endOrdinal],
    );
    for (const row of messageRows) {
      if (typeof row.item_id === 'string' && typeof row.body === 'string') {
        completedTextBodies.set(row.item_id.toLowerCase(), row.body);
      }
    }

    const rows = await db.all(
      `select
         r.ordinal,
         r.schema_version,
         case json_extract(r.payload_json, '$.payload.type')
           when 'storedTextSlice' then json_remove(json_set(r.payload_json,
             '$.payload.type', 'textDelta',
             '$.payload.text', cast(substr(cast(m.body as blob),
               json_extract(r.payload_json, '$.payload.byteOffset') + 1,
               json_extract(r.payload_json, '$.payload.byteLength')) as text)),
             '$.payload.byteOffset', '$.payload.byteLength')
           when 'storedReasoningSlice' then json_remove(json_set(r.payload_json,
             '$.payload.type', 'reasoningSummaryDelta',
             '$.payload.text', cast(substr(cast(m.body as blob),
               json_extract(r.payload_json, '$.payload.byteOffset') + 1,
               json_extract(r.payload_json, '$.payload.byteLength')) as text)),
             '$.payload.byteOffset', '$.payload.byteLength')
           when 'storedItemAccepted' then json_set(r.payload_json,
             '$.payload.type', 'itemAccepted',
             '$.payload.text', case when m.completed = 1
               and m.turn_id = json_extract(r.payload_json, '$.payload.turnId')
               then m.body end)
           else r.payload_json
         end as payload_json
       from agent_journal_records r
       left join agent_messages m
         on m.conversation_id = r.conversation_id
        and m.item_id = json_extract(r.payload_json, '$.payload.itemId')
       where r.conversation_id = ?1
         and r.ordinal >= ?2
         and r.ordinal <= ?3
         and not (
           json_extract(r.payload_json, '$.payload.type') = 'storedTextSlice'
           and m.completed = 1
           and m.role <> 'reasoningSummary'
         )
       order by r.ordinal`,
      [conversationId, startOrdinal, endOrdinal],
    );

    const events: AgentEvent[] = [];
    for (const row of rows) {
      if (integer(row.schema_version) !== 1n) {
        throw new JournalError('Corrupt');
      }
      try {
        events.push(decodeAgentEvent(Buffer.from(text(row.payload_json))));
      } catch {
        throw new JournalError('Corrupt');
      }
    }
    return { events, completedTextBodies };
  } catch (cause) {
    throw unavailable(cause);
  }
}
