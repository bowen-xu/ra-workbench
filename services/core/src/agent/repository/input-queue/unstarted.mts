// Original input_queue/unstarted.rs, c54f796: candidates are evidence, never restart permission.
import { parse, stringify } from '../../../runtime/uuid.mts';
import { QueueError } from '@research-assistant/agent-core/input-queue';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { QueueStorageError as Error, immediate, requireOpen } from '../input-queue.mts';
import { submissionError } from './admission.mts';
import * as submissions from '../submissions.mts';
import { readCompactionRevisionIn } from '../../workspace-submission.mts';

export interface UnstartedQueueAdmission {
  readonly input_id: string;
  readonly expected_revision: bigint;
  readonly submission: SubmissionRecord;
}

export function listUnstartedChecked(db: Connection, conversation: string, after: string | null, limit: number, authorize: (db: Connection) => Promise<void>): Promise<UnstartedQueueAdmission[]> {
  if (limit === 0 || limit > 64 || after !== null && isNilUuid(after)) {
    throw Error.fromQueue(new QueueError('Invalid'));
  }
  return immediate(db, async () => {
    await requireOpen(db, conversation);
    await authorize(db);
    let rows;
    try {
      rows = await db.all('select a.input_id,a.expected_revision,a.request_id from agent_input_queue_admissions a join agent_submissions s on s.conversation_id=a.conversation_id and s.request_id=a.request_id where a.conversation_id=?1 and (?2 is null or a.input_id>?2) order by a.input_id limit ?3', [conversation, after, limit]);
    } catch {
      throw new Error('Storage');
    }
    const result: UnstartedQueueAdmission[] = [];
    for (const row of rows) {
      let input_id, request;
      try {
        input_id = stringify(parse(String(row.input_id)));
        request = stringify(parse(String(row.request_id)));
      } catch {
        throw new Error('Corrupt');
      }
      let submission;
      try {
        submission = await submissions.read(db, conversation, request);
      } catch (cause) {
        throw submissionError(cause);
      }
      if (submission === null)
        throw new Error('Corrupt');
      try {
        if (await readCompactionRevisionIn(db, conversation, request) !== null) {
          continue;
        }
      } catch {
        throw new Error('Corrupt');
      }
      if (await hasMatchingTurnStarted(db, conversation, submission))
        continue;
      result.push({
        input_id,
        expected_revision: BigInt(row.expected_revision as bigint),
        submission,
      });
    }
    return result;
  });
}

export async function hasMatchingTurnStarted(db: Connection, conversation: string, submission: SubmissionRecord): Promise<boolean> {
  let rows;
  try {
    rows = await db.all('select payload_json from agent_items where conversation_id=?1 order by ordinal', [conversation]);
  } catch {
    throw new Error('Storage');
  }
  for (const row of rows) {
    let event;
    try {
      event = decodeAgentEvent(String(row.payload_json));
    } catch {
      throw new Error('Corrupt');
    }
    const payload = event.payload();
    if (payload.type !== 'turnStarted' || payload.turnId !== submission.turn_id) {
      continue;
    }
    if (payload.contextSnapshotId !== submission.context_snapshot_id || !ownedValueEqual(payload.model, submission.input.model)) {
      throw new Error('Corrupt');
    }
    return true;
  }
  return false;
}
