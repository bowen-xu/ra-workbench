// Original submissions/start_observation.rs, c54f796: immutable admission observation never opens a session.
import { ConversationProjection, decodeAgentEvent, type TurnOutcome, type TaskKind } from '@research-assistant/agent-core/protocol';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';

export class ObservationError extends Error {
  constructor(readonly kind: 'Unavailable' | 'InvalidRow' | 'Invalid' | 'IdentityMismatch' | 'PrefixInvalid', readonly original?: unknown) {
    super(kind, original === undefined ? undefined : { cause: original });
  }
}

export interface Observation {
  readonly outcome: TurnOutcome | null;
  readonly unresolved_tool_effect: boolean;
}
/** The outer Some proves admission even when its terminal outcome is absent. */
export async function observe(db: Connection, record: SubmissionRecord, expectedKind: TaskKind): Promise<{
  readonly some: TurnOutcome | null;
} | null> {
  const observation = await inspect(db, record, expectedKind);
  return observation === null ? null : { some: observation.outcome };
}

export async function inspect(db: Connection, record: SubmissionRecord, expectedKind: TaskKind): Promise<Observation | null> {
  let count: bigint;
  let rows;
  try {
    const row = await db.get('select durable_count from agent_conversations where id=?1', [record.conversation_id]);
    if (row === undefined)
      throw new Error('missing conversation');
    count = BigInt(row.durable_count as bigint);
    rows = await db.all('select ordinal,schema_version,payload_json from agent_items where conversation_id=?1 order by ordinal', [record.conversation_id]);
  } catch (error) {
    throw new ObservationError('Unavailable', error);
  }
  const projection = new ConversationProjection(record.conversation_id as ConversationId);
  let started = false;
  let outcome: TurnOutcome | null = null;
  for (const row of rows) {
    let ordinal: bigint;
    let schema: number;
    let json: string;
    try {
      ordinal = BigInt(row.ordinal as bigint);
      schema = Number(row.schema_version);
      if (ordinal < 0n || ordinal > 0xffffffffffffffffn || !Number.isInteger(schema) || schema < 0 || schema > 0xffffffff || typeof row.payload_json !== 'string') {
        throw new Error('invalid journal row');
      }
      json = row.payload_json;
    } catch (error) {
      throw new ObservationError('InvalidRow', error);
    }
    let event;
    try {
      event = decodeAgentEvent(json);
      if (schema !== 1 || ordinal !== projection.seq() || projection.apply(event) !== 'applied') {
        throw new Error('invalid prefix event');
      }
    } catch {
      throw new ObservationError('Invalid');
    }
    const payload = event.payload();
    if (payload.type === 'turnStarted' && (payload.turnId === record.turn_id || event.requestId() === record.request_id)) {
      if (started || payload.turnId !== record.turn_id || event.requestId() !== record.request_id || payload.contextSnapshotId !== record.context_snapshot_id || !ownedValueEqual(payload.model, record.input.model) || payload.taskKind !== expectedKind) {
        throw new ObservationError('IdentityMismatch');
      }
      started = true;
    }
    if (payload.type === 'turnFinished' && payload.turnId === record.turn_id) {
      if (!started || outcome !== null || event.requestId() !== record.request_id) {
        throw new ObservationError('IdentityMismatch');
      }
      outcome = payload.outcome;
    }
  }
  if (projection.seq() !== count)
    throw new ObservationError('PrefixInvalid');
  return started ? { outcome, unresolved_tool_effect: projection.hasUnknownToolOutcome() } : null;
}
