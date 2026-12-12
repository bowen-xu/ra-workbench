// Original input_queue/recovery.rs, c54f796: reauthorize and read only the current ordinary claim.
import { parse, stringify } from '../../../runtime/uuid.mts';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../../storage/connection.mts';
import { QueueStorageError as Error, immediate, requireOpen, load } from '../input-queue.mts';
import { submissionError } from './admission.mts';
import * as submissions from '../submissions.mts';
import { readCompactionRevisionIn } from '../../workspace-submission.mts';

export function readPendingPreviewChecked(db: Connection, conversation: string, authorize: (db: Connection) => Promise<void>): Promise<readonly [SubmissionRecord, InputQueue] | null> {
  return immediate(db, async () => {
    await requireOpen(db, conversation);
    await authorize(db);
    const queue = await load(db, conversation), input = queue.preparing();
    if (input === null)
      return null;
    let row;
    try {
      row = await db.get('select request_id from agent_input_queue_previews where conversation_id=?1 and input_id=?2', [conversation, input]);
    } catch {
      throw new Error('Storage');
    }
    let request;
    try {
      request = stringify(parse(String(row?.request_id)));
    } catch {
      throw new Error('Corrupt');
    }
    try {
      if (await readCompactionRevisionIn(db, conversation, request) !== null) {
        return null;
      }
    } catch {
      throw new Error('Corrupt');
    }
    try {
      if ((await db.get('select exists(select 1 from agent_input_queue_admissions where input_id=?1) as admitted', [input]))?.admitted) {
        throw new Error('Corrupt');
      }
    } catch (cause) {
      if (cause instanceof Error)
        throw cause;
      throw new Error('Storage');
    }
    let record;
    try {
      record = await submissions.read(db, conversation, request);
    } catch (cause) {
      throw submissionError(cause);
    }
    if (record === null || queue.inputs()[0]?.id !== input || queue.inputs()[0]?.text !== record.input.text) {
      throw new Error('Corrupt');
    }
    return [record, queue];
  });
}
