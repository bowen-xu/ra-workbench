// Original input_queue/preview.rs, c54f796: preview claims its exact immutable head without consuming it.
import { QueueError, type InputQueue } from '@research-assistant/agent-core/input-queue';
import { SubmissionError, validateSubmissionInput, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { UserInput } from '@research-assistant/agent-api';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import * as submissions from '../submissions.mts';
import { integer } from '../journal.mts';
import { SqlRepositoryError } from '../sql-error.mts';
import { QueueStorageError, Snapshot, immediate, requireOpen, load } from '../input-queue.mts';
import { submissionError } from './admission.mts';
import { requireUnclaimed } from './handoff-guard.mts';

const conflict = (): QueueStorageError => QueueStorageError.fromQueue(new QueueError('Conflict'));

export function preparePreviewChecked(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput, authorize: (db: Connection) => Promise<void>): Promise<readonly [SubmissionRecord, InputQueue]> {
  return immediate(db, async () => {
    await requireOpen(db, conversation);
    await authorize(db);
    return preparePreviewIn(db, conversation, request, revision, inputId, input);
  });
}

export function preparePreviewIn(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput): Promise<readonly [SubmissionRecord, InputQueue]> {
  return prepareResolvedPreviewIn(db, conversation, request, revision, inputId, input, structuredClone(input.userInput));
}
/** The queue at a preview's prepared head, as the preparation claims it once its submission is materialized: the input is the queue's head with the request's text and input, and the queue takes its prepare step at the revision. A preparation a package materializes in its own transaction has Core's participant run this claim around the record it writes (plan 5.18, fourth step). */
export async function preparedHeadIn(db: Connection, conversation: string, inputId: string, input: SubmissionInput, queuedUserInput: readonly UserInput[], revision: bigint): Promise<InputQueue> {
  const q = await load(db, conversation), head = q.nextInput();
  if (head === null || head.id !== inputId || head.text !== input.text || !ownedValueEqual(head.userInput, queuedUserInput)) {
    throw conflict();
  }
  return q.apply(revision, { kind: 'prepare', id: inputId });
}
/** What the queue requires of a preview's submission before it is written: the input is unclaimed, no submission holds the request, and the input is the queue's head with the request's text and input; the queue takes its prepare step at the revision. The preparation ran these checks after it materialized its submission; one a package materializes in its own transaction has Core's participant run them around the record it writes (plan 5.18, fourth step). */
export async function claimableHeadIn(db: Connection, conversation: string, request: string, inputId: string, input: SubmissionInput, queuedUserInput: readonly UserInput[], revision: bigint): Promise<InputQueue> {
  try {
    await requireUnclaimed(db, conversation, inputId);
  } catch (cause) {
    if (cause instanceof SqlRepositoryError) {
      throw cause.domainOr(new QueueStorageError('Storage'));
    }
    throw cause;
  }
  let prior;
  try {
    prior = await submissions.read(db, conversation, request);
  } catch (cause) {
    if (cause instanceof SubmissionError)
      throw submissionError(cause);
    throw cause;
  }
  if (prior !== null)
    throw conflict();
  return preparedHeadIn(db, conversation, inputId, input, queuedUserInput, revision);
}
/** The queue's records of a prepared head once its submission is written: the origin of the submission, the queue at its prepared head and the preview row. */
export async function claimPreviewIn(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, next: InputQueue): Promise<void> {
  const json = Snapshot.encode(next);
  await db.run('insert into agent_queue_submission_origins(conversation_id,request_id,input_id) values(?1,?2,?3)', [conversation, request, inputId]);
  await db.run('update agent_input_queues set revision=?2,snapshot_json=?3 where conversation_id=?1', [conversation, next.revision(), json]);
  await db.run('insert into agent_input_queue_previews(input_id,conversation_id,request_id,expected_revision,result_json) values(?1,?2,?3,?4,?5)', [inputId, conversation, request, revision, json]);
}

export async function prepareResolvedPreviewIn(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput, queuedUserInput: readonly UserInput[]): Promise<readonly [SubmissionRecord, InputQueue]> {
  if (isNilUuid(request) || isNilUuid(inputId)) {
    throw QueueStorageError.fromQueue(new QueueError('Invalid'));
  }
  try {
    validateSubmissionInput(input);
  } catch (cause) {
    if (cause instanceof SubmissionError)
      throw submissionError(cause);
    throw cause;
  }
  await requireOpen(db, conversation);
  const read = async () => {
    try {
      return await submissions.read(db, conversation, request);
    } catch (cause) {
      if (cause instanceof SubmissionError)
        throw submissionError(cause);
      throw cause;
    }
  };
  try {
    const prior = await db.get('select conversation_id,request_id,expected_revision,result_json from agent_input_queue_previews where input_id=?1', [inputId]);
    if (prior !== undefined) {
      if (prior.conversation_id !== conversation || prior.request_id !== request || integer(prior.expected_revision) !== revision) {
        throw conflict();
      }
      const record = await read();
      if (record === null)
        throw new QueueStorageError('Corrupt');
      if (!ownedValueEqual(record.input, input))
        throw conflict();
      if (typeof prior.result_json !== 'string') {
        throw new QueueStorageError('Storage');
      }
      return [record, Snapshot.decode(prior.result_json, conversation)];
    }
    const next = await claimableHeadIn(db, conversation, request, inputId, input, queuedUserInput, revision);
    let record;
    try {
      record = await submissions.insertIn(db, conversation, request, input);
    } catch (cause) {
      if (cause instanceof SubmissionError)
        throw submissionError(cause);
      throw cause;
    }
    await claimPreviewIn(db, conversation, request, revision, inputId, next);
    return [record, next];
  } catch (cause) {
    if (cause instanceof QueueStorageError)
      throw cause;
    if (cause instanceof QueueError)
      throw QueueStorageError.fromQueue(cause);
    throw new QueueStorageError('Storage');
  }
}
