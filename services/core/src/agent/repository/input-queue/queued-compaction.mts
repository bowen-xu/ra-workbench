// Original input_queue/queued_compaction.rs, c54f796: task facts retain I; Data facade owns admission and transaction.
import { CatalogError } from '@research-assistant/agent-core/conversation';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import { SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { SqlMutationError } from '../../../data-interface/sql-immediate/types.mts';
import * as workspaceSubmission from '../../workspace-submission.mts';
import * as submissions from '../submissions.mts';
import * as observation from '../submissions/start-observation.mts';
import { QueueStorageError, load, requireOpen, Snapshot } from '../input-queue.mts';
import { submissionError } from './admission.mts';
import { releasePreviewIn } from './cancel-preview.mts';
import { integer } from '../journal.mts';
import * as read from './queued-compaction/read.mts';

export * from './queued-compaction/types.mts';
export { readIn, requireStartableIn } from './queued-compaction/read.mts';
export { prepareIn, prepareWithContextIn, replayIn, admitIn, bookIn } from './queued-compaction/prepare.mts';
export { settleIn } from './queued-compaction/settle.mts';

export function refusal(code: CatalogError['code']): SqlMutationError {
  return new SqlMutationError('Domain', new CatalogError(code));
}

export function asSql(cause: unknown): SqlMutationError {
  return cause instanceof SqlMutationError ? cause : cause instanceof CatalogError ? new SqlMutationError('Domain', cause) : new SqlMutationError('Sql', cause);
}

export function domain(error: unknown): SqlMutationError {
  if (!(error instanceof QueueStorageError))
    throw error;
  const code = error.kind === 'Queue' ? error.queueError?.code : error.kind;
  return refusal(code === 'Invalid' ? 'InvalidInput' : code === 'Conflict' ? 'Conflict' : code === 'Busy' || code === 'Paused' ? 'Busy' : code === 'Capacity' ? 'TooLarge' : code === 'Closed' ? 'NotFound' : code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
}

export function writing(error: unknown): SqlMutationError {
  if (!(error instanceof workspaceSubmission.WorkspaceSubmissionError)) {
    throw error;
  }
  if (error.kind === 'Unbound')
    return refusal('NotFound');
  if (error.kind === 'Input') {
    if (!(error.original instanceof SubmissionError))
      throw error;
    const code = error.original.code;
    return refusal(code === 'Conflict' || code === 'InvalidInput' || code === 'Corrupt' ? code : 'Unavailable');
  }
  return refusal('Unavailable');
}

export async function authorize(db: Connection, conversation: string, workspaceResource: string): Promise<void> {
  try {
    await workspaceSubmission.checkBinding(db, conversation, workspaceResource);
  } catch (cause) {
    throw writing(cause);
  }
}

export async function queue(db: Connection, conversation: string): Promise<InputQueue> {
  try {
    return await load(db, conversation);
  } catch (cause) {
    if (cause instanceof QueueStorageError)
      throw domain(cause);
    throw cause;
  }
}

export async function saved(db: Connection, conversation: string, request: string): Promise<SubmissionRecord> {
  let result;
  try {
    result = await submissions.read(db, conversation, request);
  } catch (cause) {
    throw domain(submissionError(cause));
  }
  if (result === null)
    throw refusal('Corrupt');
  return result;
}

export async function saveQueue(db: Connection, value: InputQueue): Promise<string> {
  let json: string;
  try {
    json = Snapshot.encode(value);
  } catch (cause) {
    throw domain(cause);
  }
  try {
    const result = await db.run('update agent_input_queues set revision=?2,snapshot_json=?3 where conversation_id=?1', [value.conversationId(), value.revision(), json]);
    if (BigInt(result.changes) !== 1n)
      throw refusal('Corrupt');
    return json;
  } catch (cause) {
    throw asSql(cause);
  }
}

export async function currentRequest(db: Connection, conversation: string, input: string): Promise<string | null> {
  try {
    const row = await db.get('select conversation_id,request_id from agent_input_queue_previews where input_id=?1', [input]);
    if (row === undefined)
      return null;
    if (row.conversation_id !== conversation)
      throw refusal('Conflict');
    if (typeof row.request_id !== 'string')
      throw refusal('Corrupt');
    return row.request_id;
  } catch (cause) {
    throw asSql(cause);
  }
}

export async function frozenScopeIn(db: Connection, conversation: string, workspaceResource: string, input: string, request: string): Promise<boolean> {
  const preparation = await read.preparation(db, conversation, input, request);
  if (preparation === null)
    return false;
  const claim = preparation[0];
  const record = await saved(db, conversation, request);
  let expected;
  try {
    await workspaceSubmission.validateScope(record, workspaceResource);
    expected = await workspaceSubmission.readCompactionRevisionIn(db, conversation, request);
  } catch (cause) {
    throw writing(cause);
  }
  if (claim.resource_id !== workspaceResource || expected !== claim.expected_revision || rustTrim(record.input.text) !== '/compact') {
    throw refusal('Corrupt');
  }
  try {
    return (await db.get('select input_id from agent_queue_submission_origins where conversation_id=?1 and request_id=?2', [conversation, request]))?.input_id === input;
  } catch (cause) {
    throw asSql(cause);
  }
}

export async function cancelUnstartedIn(db: Connection, conversation: string, workspaceResource: string, request: string, revision: bigint, input: string, preview: string): Promise<InputQueue> {
  try {
    await requireOpen(db, conversation);
  } catch (cause) {
    throw domain(cause);
  }
  await read.requireStartableIn(db, conversation, preview);
  const record = await saved(db, conversation, preview);
  await authorize(db, conversation, workspaceResource);
  if (await read.terminal(db, record) !== null)
    throw refusal('Conflict');
  let observed;
  try {
    observed = await observation.observe(db, record, 'compact');
  } catch (cause) {
    if (cause instanceof observation.ObservationError && cause.kind === 'Unavailable') {
      throw new SqlMutationError('Sql', cause.original);
    }
    throw refusal('Corrupt');
  }
  if (observed !== null)
    throw refusal('Conflict');
  return releasePreviewIn(db, conversation, request, revision, input, preview);
}
