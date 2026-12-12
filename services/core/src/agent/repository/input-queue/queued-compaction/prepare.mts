// Original queued_compaction/prepare.rs, c54f796: original preparation receipt is independent of later queue/task settlement.
import { QueueError, type InputQueue } from '@research-assistant/agent-core/input-queue';
import { rustTrim, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../../storage/connection.mts';
import type { ContextNeed, WorkspaceContextReader } from '../../../workspace-context.mts';
import * as workspaceSubmission from '../../../workspace-submission.mts';
import * as submissions from '../../submissions.mts';
import * as steeringSkills from '../../../skills/steering.mts';
import type { QueuePreviewRetirement } from '../../../../data-interface/sql-immediate/preview-cancel/types.mts';
import { Flow } from '../../../../ai/structured-resource-validation/flow.mts';
import { SqlMutationError } from '../../../../data-interface/sql-immediate/types.mts';
import { SqlRepositoryError } from '../../sql-error.mts';
import { integer } from '../../journal.mts';
import { requireUnclaimed } from '../handoff-guard.mts';
import { QueueStorageError } from '../../input-queue.mts';
import { submissionError } from '../admission.mts';
import { refusal, asSql, domain, writing, authorize, currentRequest, queue, saved, saveQueue } from '../queued-compaction.mts';
import { prepareCommand, type PrepareIntent, type PrepareSource, type QueuedCompactionState } from './types.mts';
import * as read from './read.mts';

export async function replayIn(db: Connection, intent: PrepareIntent): Promise<QueuedCompactionState | null> {
  await authorize(db, intent.conversationId, intent.resourceId);
  const command = prepareCommand(intent);
  try {
    const prior = await db.get('select command_json from agent_input_queue_receipts where request_id=?1', [intent.requestId]);
    if (prior === undefined)
      return null;
    if (prior.command_json !== command)
      throw refusal('Conflict');
    const preparation = await read.preparation(db, intent.conversationId, intent.inputId, intent.requestId);
    if (preparation === null)
      throw refusal('Corrupt');
    const [claim, frozen] = preparation;
    const record = await saved(db, intent.conversationId, intent.requestId);
    let expected;
    try {
      expected = await workspaceSubmission.readCompactionRevisionIn(db, intent.conversationId, intent.requestId);
    } catch (cause) {
      throw writing(cause);
    }
    if (expected !== claim.expected_revision || rustTrim(record.input.text) !== '/compact') {
      throw refusal('Corrupt');
    }
    return {
      record,
      queue: frozen,
      claimRevision: claim.expected_queue_revision,
      expectedRevision: claim.expected_revision,
      outcome: null,
      current: true,
      retirement: null,
    };
  } catch (cause) {
    throw asSql(cause);
  }
}

export async function prepareIn(db: Connection, intent: PrepareIntent, source: PrepareSource, previousRetirement: QueuePreviewRetirement | null): Promise<QueuedCompactionState> {
  try {
    return await prepareWithContextIn(db, intent, source, previousRetirement, null);
  } catch (flow) {
    if (!(flow instanceof Flow))
      throw flow;
    if (flow.kind === 'fail')
      throw flow.failure.error;
    throw new Error('static queue compaction cannot pause for Native');
  }
}
/** The part of a queued compaction's intent and of its request that the queue's admission reads. */
export type AdmissionIntent = Pick<PrepareIntent, 'conversationId' | 'resourceId' | 'inputId' | 'requestId' | 'expectedQueueRevision' | 'expectedRevision' | 'previousRequestId'>;
type Stated = Pick<workspaceSubmission.WorkspaceSubmissionRequest, 'conversationId' | 'requestId' | 'context' | 'text' | 'userInput'>;
/** The queue's admission of a queued compaction, before anything is materialized: the request is the intent's; the input is unclaimed and is the queue's head with the request's text and input at the expected queue revision; no request holds it; the previous preparation of the same input is named and ended, or there is none to name; no submission holds the request; and the conversation is at the expected compaction revision. Answers the queue at its prepared head. A preparation a package materializes in its own transaction has Core's participant run it before the record it writes (plan 5.18, fourth step); the preparation Core ran itself kept these steps inside `prepareWithContextIn`. */
export async function admitIn(db: Connection, intent: AdmissionIntent, request: Stated, previousRetirement: QueuePreviewRetirement | null): Promise<InputQueue> {
  const conversation = intent.conversationId;
  if (request.conversationId !== conversation || request.requestId !== intent.requestId || request.context.resourceId !== intent.resourceId || rustTrim(request.text) !== '/compact') {
    throw refusal('InvalidInput');
  }
  try {
    await requireUnclaimed(db, conversation, intent.inputId);
  } catch (cause) {
    if (cause instanceof SqlRepositoryError) {
      throw cause.kind === 'Sql' ? new SqlMutationError('Sql', cause.original) : domain(cause.original as QueueStorageError);
    }
    throw cause;
  }
  const q = await queue(db, conversation), head = q.nextInput();
  if (q.revision() !== intent.expectedQueueRevision || head === null || head.id !== intent.inputId || head.text !== request.text || !ownedValueEqual(head.userInput, request.userInput)) {
    throw refusal('Conflict');
  }
  if (await currentRequest(db, conversation, intent.inputId) !== null) {
    throw refusal('Busy');
  }
  const previous = await db.get('select request_id from agent_queue_submission_origins where conversation_id=?1 and input_id=?2 order by rowid desc limit 1', [conversation, intent.inputId]);
  if (intent.previousRequestId === null && previous === undefined) {
    await read.rejectLegacyCandidate(db, conversation, intent.inputId);
  } else if (intent.previousRequestId !== null && previous?.request_id === intent.previousRequestId) {
    const old = await saved(db, conversation, intent.previousRequestId);
    const prepared = await read.preparation(db, conversation, intent.inputId, intent.previousRequestId);
    if (prepared === null)
      throw refusal('Conflict');
    const proof = previousRetirement;
    const retired = proof !== null && proof.intent.conversationId === conversation && proof.intent.resourceId === intent.resourceId && proof.intent.inputId === intent.inputId && proof.intent.previewRequestId === intent.previousRequestId && proof.receipt.operationId === proof.intent.requestId;
    const outcome = retired ? null : await read.terminal(db, old);
    if (prepared[1].preparing() !== intent.inputId || !(retired || outcome === 'failed' || outcome === 'canceled' || outcome === 'interrupted')) {
      throw refusal('Conflict');
    }
  } else {
    throw refusal('Conflict');
  }
  try {
    if (await submissions.read(db, conversation, intent.requestId) !== null) {
      throw refusal('Conflict');
    }
  } catch (cause) {
    if (cause instanceof SqlMutationError)
      throw cause;
    throw domain(submissionError(cause));
  }
  const actual = integer((await db.get('select durable_count from agent_conversations where id=?1', [conversation]))?.durable_count);
  if (actual !== intent.expectedRevision)
    throw refusal('Conflict');
  try {
    return q.apply(intent.expectedQueueRevision, { kind: 'prepare', id: intent.inputId });
  } catch (cause) {
    if (cause instanceof QueueError) {
      throw domain(QueueStorageError.fromQueue(cause));
    }
    throw cause;
  }
}
/** The queue's records of an admitted queued compaction once its submission is written: the origin of the submission, the queue at its prepared head, the preview row with the claim, and the queue's receipt of the preparation with Core's frozen command. */
export async function bookIn(db: Connection, intent: AdmissionIntent, command: string, next: InputQueue): Promise<void> {
  const conversation = intent.conversationId;
  await db.run('insert into agent_queue_submission_origins(conversation_id,request_id,input_id) values(?1,?2,?3)', [conversation, intent.requestId, intent.inputId]);
  const json = await saveQueue(db, next);
  await db.run('insert into agent_input_queue_previews(input_id,conversation_id,request_id,expected_revision,result_json) values(?1,?2,?3,?4,?5)', [intent.inputId, conversation, intent.requestId, intent.expectedQueueRevision, json]);
  await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [intent.requestId, conversation, command, json]);
}

export async function prepareWithContextIn(db: Connection, intent: PrepareIntent, source: PrepareSource, previousRetirement: QueuePreviewRetirement | null, workspaceSource: WorkspaceContextReader | null): Promise<QueuedCompactionState> {
  try {
    const replay = await replayIn(db, intent);
    if (replay !== null)
      return replay;
    const command = prepareCommand(intent);
    const conversation = intent.conversationId;
    const request = source.request;
    const next = await admitIn(db, intent, request, previousRetirement);
    try {
      await workspaceSubmission.checkCompactionPrepareIn(db, conversation, intent.requestId, request.text, intent.expectedRevision);
    } catch (cause) {
      throw writing(cause);
    }
    let input;
    try {
      input = await workspaceSubmission.materializeSubmissionWithContext(db, source.store, request, source.model, workspaceSource, source.confirmed);
    } catch (flow) {
      if (flow instanceof Flow)
        throw flow.mapError(writing);
      throw flow;
    }
    let record;
    try {
      record = await submissions.insertIn(db, conversation, intent.requestId, input);
    } catch (cause) {
      throw domain(submissionError(cause));
    }
    try {
      await workspaceSubmission.freezeCompactionIn(db, record, intent.expectedRevision);
    } catch (cause) {
      throw writing(cause);
    }
    try {
      await steeringSkills.freezeGrants(db, source.store, record);
    } catch {
      throw refusal('Unavailable');
    }
    await bookIn(db, intent, command, next);
    return {
      record,
      queue: next,
      claimRevision: intent.expectedQueueRevision,
      expectedRevision: intent.expectedRevision,
      outcome: null,
      current: true,
      retirement: null,
    };
  } catch (cause) {
    if (cause instanceof Flow)
      throw cause;
    throw Flow.original(asSql(cause));
  }
}
