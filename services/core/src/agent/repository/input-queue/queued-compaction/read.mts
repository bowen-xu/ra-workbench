// Original queued_compaction/read.rs, c54f796: frozen preparation and immutable terminal facts.
import { decodeAgentEvent, type AgentEvent, type TurnOutcome } from '@research-assistant/agent-core/protocol';
import { ConversationId } from '@research-assistant/agent-core/conversation';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid, ownedValueEqual, rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../../storage/connection.mts';
import * as workspaceSubmission from '../../../workspace-submission.mts';
import { Snapshot } from '../../input-queue.mts';
import { integer } from '../../journal.mts';
import { refusal, asSql, domain, writing, authorize, currentRequest, queue, saved } from '../queued-compaction.mts';
import { PrepareRecordSerde, ids, type PrepareRecord, type ReadIntent, type QueuedCompactionRead } from './types.mts';

export async function preparation(db: Connection, conversation: string, input: string, request: string): Promise<readonly [PrepareRecord, InputQueue] | null> {
  try {
    const row = await db.get('select conversation_id,command_json,result_json from agent_input_queue_receipts where request_id=?1', [request]);
    if (row === undefined)
      return null;
    let record: PrepareRecord;
    try {
      if (typeof row.command_json !== 'string')
        throw new Error();
      record = PrepareRecordSerde.decode(Buffer.from(row.command_json));
    } catch {
      throw refusal('Conflict');
    }
    if (row.conversation_id !== conversation || record.kind !== 'queuedCompactionPrepare:v1' || record.conversation_id !== conversation || record.input_id !== input || record.request_id !== request) {
      throw refusal('Conflict');
    }
    let snapshot: InputQueue;
    try {
      if (typeof row.result_json !== 'string')
        throw new Error();
      snapshot = Snapshot.decode(row.result_json, conversation);
    } catch (cause) {
      throw domain(cause);
    }
    if (record.expected_queue_revision === (1n << 64n) - 1n || snapshot.revision() !== record.expected_queue_revision + 1n || snapshot.preparing() !== input) {
      throw refusal('Corrupt');
    }
    return [record, snapshot];
  } catch (cause) {
    throw asSql(cause);
  }
}

export async function terminal(db: Connection, record: SubmissionRecord): Promise<TurnOutcome | null> {
  try {
    const rows = await db.all("select payload_json from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.type') in ('turnStarted','turnFinished') order by ordinal limit 3", [record.conversation_id, record.turn_id]);
    const events: AgentEvent[] = rows.map(row => {
      let event;
      try {
        if (typeof row.payload_json !== 'string')
          throw new Error();
        event = decodeAgentEvent(row.payload_json);
      } catch {
        throw refusal('Corrupt');
      }
      if (event.conversationId() !== record.conversation_id)
        throw refusal('Corrupt');
      return event;
    });
    const validStart = (event: AgentEvent): boolean => {
      const payload = event.payload();
      return event.requestId() === record.request_id && payload.type === 'turnStarted' && payload.taskKind === 'compact' && payload.turnId === record.turn_id && payload.contextSnapshotId === record.context_snapshot_id && ownedValueEqual(payload.model, record.input.model);
    };
    if (events.length === 0)
      return null;
    const start = events[0];
    if (start === undefined || !validStart(start))
      throw refusal('Corrupt');
    if (events.length === 1)
      return null;
    if (events.length === 2) {
      const payload = events[1]?.payload();
      if (payload?.type === 'turnFinished' && payload.turnId === record.turn_id) {
        return payload.outcome;
      }
    }
    throw refusal('Corrupt');
  } catch (cause) {
    throw asSql(cause);
  }
}

export async function readIn(db: Connection, intent: ReadIntent): Promise<QueuedCompactionRead | null> {
  ids([intent.conversationId, intent.resourceId, intent.inputId]);
  if (intent.requestId !== null && isNilUuid(intent.requestId)) {
    throw refusal('InvalidInput');
  }
  await authorize(db, intent.conversationId, intent.resourceId);
  const pointer = await currentRequest(db, intent.conversationId, intent.inputId);
  const latest = await queue(db, intent.conversationId);
  let request = intent.requestId ?? pointer;
  try {
    if (request === null && latest.inputs().some(input => input.id === intent.inputId)) {
      const previous = await db.get('select request_id from agent_queue_submission_origins where conversation_id=?1 and input_id=?2 order by rowid desc limit 1', [intent.conversationId, intent.inputId]);
      if (previous === undefined) {
        await rejectLegacyCandidate(db, intent.conversationId, intent.inputId);
      } else {
        try {
          if (typeof previous.request_id !== 'string')
            throw new Error();
          request = ConversationId.fromUuid(previous.request_id);
        } catch {
          throw refusal('Corrupt');
        }
      }
    }
    if (request === null)
      return null;
    const origin = await db.get('select input_id from agent_queue_submission_origins where conversation_id=?1 and request_id=?2', [intent.conversationId, request]);
    if (origin === undefined)
      return null;
    if (origin.input_id !== intent.inputId)
      throw refusal('Conflict');
    const record = await saved(db, intent.conversationId, request);
    let expected;
    try {
      expected = await workspaceSubmission.readCompactionRevisionIn(db, intent.conversationId, request);
    } catch (cause) {
      throw writing(cause);
    }
    if (expected === null) {
      return pointer !== request ? null : {
        kind: 'Submission',
        record,
        queue: await queue(db, intent.conversationId),
      };
    }
    const prior = await preparation(db, intent.conversationId, intent.inputId, request);
    if (prior === null)
      throw refusal('Corrupt');
    const [claim, frozen] = prior;
    if (claim.resource_id !== intent.resourceId || claim.expected_revision !== expected || rustTrim(record.input.text) !== '/compact') {
      throw refusal('Corrupt');
    }
    const current = pointer === request && latest.preparing() === intent.inputId;
    return {
      kind: 'Compact',
      value: {
        record,
        queue: current ? latest : frozen,
        claimRevision: claim.expected_queue_revision,
        expectedRevision: expected,
        outcome: await terminal(db, record),
        current,
        retirement: null,
      },
    };
  } catch (cause) {
    throw asSql(cause);
  }
}

export async function rejectLegacyCandidate(db: Connection, conversation: string, input: string): Promise<void> {
  let expected;
  try {
    expected = await workspaceSubmission.readCompactionRevisionIn(db, conversation, input);
  } catch (cause) {
    throw writing(cause);
  }
  if (expected !== null) {
    const record = await saved(db, conversation, input);
    if (rustTrim(record.input.text) !== '/compact')
      throw refusal('Corrupt');
    throw refusal('Conflict');
  }
}

export async function requireStartableIn(db: Connection, conversation: string, request: string): Promise<void> {
  try {
    if (integer((await db.get("select exists(select 1 from sqlite_schema where type='table' and name='agent_queue_submission_origins') as present"))?.present) === 0n) {
      return;
    }
    const row = await db.get('select input_id from agent_queue_submission_origins where conversation_id=?1 and request_id=?2', [conversation, request]);
    if (row === undefined)
      return;
    let input: string;
    try {
      if (typeof row.input_id !== 'string')
        throw new Error();
      input = ConversationId.fromUuid(row.input_id);
    } catch {
      throw refusal('Corrupt');
    }
    const prior = await preparation(db, conversation, input, request);
    if (prior === null)
      throw refusal('Conflict');
    const [claim, frozen] = prior;
    const result = await readIn(db, {
      conversationId: conversation,
      resourceId: claim.resource_id,
      inputId: input,
      requestId: request,
    });
    if (result?.kind !== 'Compact')
      throw refusal('Conflict');
    const original = frozen.inputs().find(value => value.id === input);
    if (original === undefined)
      throw refusal('Corrupt');
    if (!result.value.current || !ownedValueEqual(result.value.queue.inputs().find(value => value.id === input), original)) {
      throw refusal('Conflict');
    }
  } catch (cause) {
    throw asSql(cause);
  }
}
