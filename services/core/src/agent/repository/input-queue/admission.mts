// Original input_queue/admission.rs, c54f796: immutable admission receipt and original image manifest.
import { QueueError, type InputQueue } from '@research-assistant/agent-core/input-queue';
import { validateSubmissionInput, SubmissionError, type SubmissionInput, type SubmissionRecord, type SubmissionImage } from '@research-assistant/agent-core/submission';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import * as submissions from '../submissions.mts';
import { integer } from '../journal.mts';
import { SqlRepositoryError } from '../sql-error.mts';
import { QueueStorageError, Snapshot, immediate, requireOpen, load } from '../input-queue.mts';
import { requireUnclaimed } from './handoff-guard.mts';

export function submissionError(error: unknown): QueueStorageError {
  if (!(error instanceof SubmissionError))
    throw error;
  return error.code === 'Conflict' ? QueueStorageError.fromQueue(new QueueError('Conflict')) : error.code === 'InvalidInput' ? QueueStorageError.fromQueue(new QueueError('Invalid')) : new QueueStorageError(error.code === 'Corrupt' ? 'Corrupt' : 'Storage');
}

async function submission<Value>(operation: () => Promise<Value>): Promise<Value> {
  try {
    return await operation();
  } catch (cause) {
    if (cause instanceof SubmissionError)
      throw submissionError(cause);
    throw cause;
  }
}

function validate(input: SubmissionInput): void {
  try {
    validateSubmissionInput(input);
  } catch (cause) {
    if (cause instanceof SubmissionError)
      throw submissionError(cause);
    throw cause;
  }
}
const conflict = (): QueueStorageError => QueueStorageError.fromQueue(new QueueError('Conflict'));

export function admitChecked(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput, authorize: (db: Connection) => Promise<void>): Promise<readonly [SubmissionRecord, InputQueue]> {
  return admitWithPolicy(db, conversation, request, revision, inputId, input, [], false, authorize);
}

export function admitCheckedWithImages(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput, images: readonly SubmissionImage[], authorize: (db: Connection) => Promise<void>): Promise<readonly [SubmissionRecord, InputQueue]> {
  return admitWithPolicy(db, conversation, request, revision, inputId, input, images, false, authorize);
}

export function admitAndResumeChecked(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput, authorize: (db: Connection) => Promise<void>): Promise<readonly [SubmissionRecord, InputQueue]> {
  return admitWithPolicy(db, conversation, request, revision, inputId, input, [], true, authorize);
}

function admitWithPolicy(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput, images: readonly SubmissionImage[], resume: boolean, authorize: (db: Connection) => Promise<void>): Promise<readonly [SubmissionRecord, InputQueue]> {
  if (isNilUuid(request) || isNilUuid(inputId)) {
    return Promise.reject(QueueStorageError.fromQueue(new QueueError('Invalid')));
  }
  validate(input);
  return immediate(db, () => admitInTx(db, conversation, request, revision, inputId, input, images, resume, authorize));
}

export async function admitInTx(db: Connection, conversation: string, request: string, revision: bigint, inputId: string, input: SubmissionInput, images: readonly SubmissionImage[], resume: boolean, authorize: (db: Connection) => Promise<void>): Promise<readonly [SubmissionRecord, InputQueue]> {
  if (isNilUuid(request) || isNilUuid(inputId)) {
    throw QueueStorageError.fromQueue(new QueueError('Invalid'));
  }
  validate(input);
  await requireOpen(db, conversation);
  await authorize(db);
  try {
    const prior = await db.get('select conversation_id,request_id,expected_revision,result_json from agent_input_queue_admissions where input_id=?1', [inputId]);
    if (prior !== undefined) {
      if (prior.conversation_id !== conversation || prior.request_id !== request || integer(prior.expected_revision) !== revision) {
        throw conflict();
      }
      const record = await submission(() => submissions.read(db, conversation, request));
      if (record === null)
        throw new QueueStorageError('Corrupt');
      if (!ownedValueEqual(record.input, input))
        throw conflict();
      if (typeof prior.result_json !== 'string') {
        throw new QueueStorageError('Storage');
      }
      return [record, Snapshot.decode(prior.result_json, conversation)];
    }
    try {
      await requireUnclaimed(db, conversation, inputId);
    } catch (cause) {
      if (cause instanceof SqlRepositoryError) {
        throw cause.domainOr(new QueueStorageError('Storage'));
      }
      throw cause;
    }
    const existing = await submission(() => submissions.read(db, conversation, request));
    let prepared = false;
    if (existing !== null) {
      const linked = integer((await db.get('select exists(select 1 from agent_input_queue_previews where input_id=?1 and conversation_id=?2 and request_id=?3) as present', [inputId, conversation, request]))?.present) !== 0n;
      if (!linked || !ownedValueEqual(existing.input, input))
        throw conflict();
      prepared = true;
    }
    const queue = await load(db, conversation), head = queue.nextInput();
    if (queue.preparing() !== inputId || head === null || head.text !== input.text || !prepared && !ownedValueEqual(head.userInput, input.userInput)) {
      throw conflict();
    }
    let next = queue.apply(revision, { kind: 'admitted', id: inputId });
    if (resume && next.paused()) {
      next = next.apply(next.revision(), { kind: 'resume' });
    }
    const record = await submission(() => submissions.insertIn(db, conversation, request, input));
    await submission(() => submissions.insertImageManifest(db, conversation, request, images));
    const snapshot = Snapshot.encode(next);
    await db.run('insert or ignore into agent_queue_submission_origins(conversation_id,request_id,input_id) values(?1,?2,?3)', [conversation, request, inputId]);
    await db.run('update agent_input_queues set revision=?2,snapshot_json=?3 where conversation_id=?1', [conversation, next.revision(), snapshot]);
    await db.run('insert into agent_input_queue_admissions(input_id,conversation_id,request_id,expected_revision,result_json) values(?1,?2,?3,?4,?5)', [inputId, conversation, request, revision, snapshot]);
    return [record, next];
  } catch (cause) {
    if (cause instanceof QueueStorageError)
      throw cause;
    if (cause instanceof QueueError)
      throw QueueStorageError.fromQueue(cause);
    throw new QueueStorageError('Storage');
  }
}
