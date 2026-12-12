export const MAX_EXPORT_EVENTS = 200000n;
export const MAX_EXPORT_BYTES = 64n * 1024n * 1024n;
// Original catalog/export.rs, c54f796: consistent read-only normalized transcript snapshot, bounded before body read.
import { ConversationExport, type ConversationId, type ConversationSummary } from '@research-assistant/agent-core/conversation';
import { ConversationProjection, decodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import type { Connection } from '../../../storage/connection.mts';
import { decode, summaryColumns, type SqliteConversationCatalog } from '../catalog.mts';

export class SnapshotExportError extends Error {
  constructor(readonly code: 'NotFound' | 'TooLarge' | 'Corrupt' | 'Unavailable') {
    super(code);
  }
}

export function validateExtent(count: bigint, bytes: bigint, watermark: bigint): void {
  if (count < 0n || bytes < 0n || count !== watermark) {
    throw new SnapshotExportError('Corrupt');
  }
  if (count > MAX_EXPORT_EVENTS || bytes > MAX_EXPORT_BYTES) {
    throw new SnapshotExportError('TooLarge');
  }
}

export async function readSnapshot(db: Connection, id: ConversationId): Promise<readonly [ConversationSummary, readonly AgentEvent[]]> {
  try {
    await db.exec('BEGIN DEFERRED');
    try {
      let row;
      let extent;
      let rows;
      try {
        row = await db.get(`select ${summaryColumns} from agent_conversations where id=?1`, [id]);
      } catch {
        throw new SnapshotExportError('Unavailable');
      }
      if (row === undefined)
        throw new SnapshotExportError('NotFound');
      let summary;
      try {
        summary = decode(row);
      } catch {
        throw new SnapshotExportError('Corrupt');
      }
      try {
        extent = await db.get('select count(*) as count,coalesce(sum(length(cast(payload_json as blob))),0) as bytes from agent_items where conversation_id=?1', [id]);
      } catch {
        throw new SnapshotExportError('Unavailable');
      }
      validateExtent(BigInt(extent?.count as bigint), BigInt(extent?.bytes as bigint), summary.durable_count);
      try {
        rows = await db.all('select ordinal,schema_version,payload_json from agent_items where conversation_id=?1 order by ordinal', [id]);
      } catch {
        throw new SnapshotExportError('Unavailable');
      }
      const events: AgentEvent[] = [];
      for (const item of rows) {
        try {
          const ordinal = BigInt(item.ordinal as bigint);
          if (Number(item.schema_version) !== 1 || ordinal < 0n || ordinal !== BigInt(events.length) || typeof item.payload_json !== 'string') {
            throw new Error();
          }
          const event = decodeAgentEvent(item.payload_json);
          if (event.seq() !== BigInt(events.length) + 1n || event.conversationId() !== id) {
            throw new Error();
          }
          events.push(event);
        } catch {
          throw new SnapshotExportError('Corrupt');
        }
      }
      await db.exec('COMMIT');
      return [summary, events];
    } catch (cause) {
      try {
        await db.exec('ROLLBACK');
      } catch { }
      throw cause;
    }
  } catch (cause) {
    throw cause instanceof SnapshotExportError ? cause : new SnapshotExportError('Unavailable');
  }
}

function projectHistory(saved: readonly [ConversationSummary, readonly AgentEvent[]]): readonly [ConversationSummary, ConversationProjection] {
  const [summary, events] = saved;
  const projection = new ConversationProjection(summary.id);
  try {
    for (const event of events)
      projection.apply(event);
  } catch {
    throw new SnapshotExportError('Corrupt');
  }
  if (projection.seq() !== summary.durable_count) {
    throw new SnapshotExportError('Corrupt');
  }
  return [summary, projection];
}

async function snapshotWith<T>(owner: SqliteConversationCatalog, id: ConversationId, project: (saved: readonly [ConversationSummary, readonly AgentEvent[]]) => T): Promise<T> {
  return owner.workerRetention.spawn(async () => {
    let guard;
    try {
      guard = await owner.connection.lock();
    } catch {
      throw new SnapshotExportError('Unavailable');
    }
    let saved;
    try {
      saved = await readSnapshot(guard.raw, id);
    } finally {
      await guard.close();
    }
    return project(saved);
  });
}

export function projectionSnapshot(owner: SqliteConversationCatalog, id: ConversationId) {
  return snapshotWith(owner, id, projectHistory);
}

export function projectSnapshot(saved: readonly [ConversationSummary, readonly AgentEvent[]]): ConversationExport {
  const [summary, projection] = projectHistory(saved);
  try {
    return ConversationExport.fromProjection(summary, projection);
  } catch {
    throw new SnapshotExportError('Corrupt');
  }
}

export function exportSnapshot(owner: SqliteConversationCatalog, id: ConversationId) {
  return snapshotWith(owner, id, projectSnapshot);
}
