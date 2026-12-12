// Original input_queue/cancel_preview.rs, c54f796: cancellation releases the claim and preserves input.
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { SubmissionError } from '@research-assistant/agent-core/submission';
import { QueueError, type InputQueue } from '@research-assistant/agent-core/input-queue';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../storage/connection.mts';
import { SqlMutationError } from '../../../data-interface/sql-immediate/types.mts';
import { QueueStorageError, Snapshot, immediate, requireOpen, load } from '../input-queue.mts';
import * as workspaceSubmission from '../../workspace-submission.mts';

const refusal = (code: CatalogError['code']) => new SqlMutationError('Domain', new CatalogError(code));
const command = (revision: bigint, input: string, preview: string): string => new TextDecoder().decode(encodeJsonValue([1n, revision, ['cancelPreview', input, preview]]));

export function cancelPreviewChecked(db: Connection, conversation: string, request: string, revision: bigint, input: string, preview: string, authorize: (db: Connection) => Promise<void>): Promise<InputQueue> {
  if ([request, input, preview].some(isNilUuid)) {
    throw QueueStorageError.fromQueue(new QueueError('Invalid'));
  }
  return immediate(db, async () => {
    await requireOpen(db, conversation);
    await authorize(db);
    try {
      return await cancelPreviewIn(db, conversation, request, revision, input, preview);
    } catch (cause) {
      throw legacyError(cause as SqlMutationError);
    }
  });
}

export async function readCancelPreviewReceipt(db: Connection, conversation: string, request: string, revision: bigint, input: string, preview: string): Promise<InputQueue | null> {
  let row;
  try {
    row = await db.get('select conversation_id,command_json,result_json from agent_input_queue_receipts where request_id=?1', [request]);
  } catch (cause) {
    throw new SqlMutationError('Sql', cause);
  }
  if (row === undefined)
    return null;
  if (row.conversation_id !== conversation || row.command_json !== command(revision, input, preview)) {
    throw refusal('Conflict');
  }
  let queue;
  try {
    queue = Snapshot.decode(String(row.result_json), conversation);
  } catch (cause) {
    throw domain(cause as QueueStorageError);
  }
  if (revision === 0xffffffffffffffffn || queue.revision() !== revision + 1n || !queue.paused() || queue.preparing() !== null || !queue.inputs().some(value => value.id === input)) {
    throw refusal('Corrupt');
  }
  return queue;
}

export async function cancelPreviewIn(db: Connection, conversation: string, request: string, revision: bigint, input: string, preview: string): Promise<InputQueue> {
  if ([conversation, request, input, preview].some(isNilUuid)) {
    throw refusal('InvalidInput');
  }
  try {
    await requireOpen(db, conversation);
  } catch (cause) {
    throw domain(cause as QueueStorageError);
  }
  let compact;
  try {
    compact = await workspaceSubmission.readCompactionRevisionIn(db, conversation, preview);
  } catch (cause) {
    if (!(cause instanceof workspaceSubmission.WorkspaceSubmissionError)) {
      throw cause;
    }
    if (cause.kind === 'Input' && !(cause.original instanceof SubmissionError)) {
      throw cause.original;
    }
    throw refusal(cause.kind === 'Input' && cause.original instanceof SubmissionError && cause.original.code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
  }
  if (compact !== null)
    throw refusal('Conflict');
  return releasePreviewIn(db, conversation, request, revision, input, preview);
}

export async function releasePreviewIn(db: Connection, conversation: string, request: string, revision: bigint, input: string, preview: string): Promise<InputQueue> {
  const old = await readCancelPreviewReceipt(db, conversation, request, revision, input, preview);
  if (old !== null)
    return old;
  try {
    const linked = (await db.get('select exists(select 1 from agent_input_queue_previews where input_id=?1 and conversation_id=?2 and request_id=?3) as present', [input, conversation, preview]))?.present;
    const admitted = (await db.get('select exists(select 1 from agent_input_queue_admissions where input_id=?1) as present', [input]))?.present;
    if (!linked || admitted)
      throw refusal('Conflict');
    let queue;
    try {
      queue = (await load(db, conversation)).apply(revision, { kind: 'release', id: input });
    } catch (cause) {
      throw domain(cause instanceof QueueError ? QueueStorageError.fromQueue(cause) : cause as QueueStorageError);
    }
    let json;
    try {
      json = Snapshot.encode(queue);
    } catch (cause) {
      throw domain(cause as QueueStorageError);
    }
    await db.run('update agent_input_queues set revision=?2,snapshot_json=?3 where conversation_id=?1', [conversation, queue.revision(), json]);
    await db.run('delete from agent_input_queue_previews where input_id=?1', [input]);
    await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [request, conversation, command(revision, input, preview), json]);
    return queue;
  } catch (cause) {
    throw cause instanceof SqlMutationError ? cause : new SqlMutationError('Sql', cause);
  }
}

export function domain(error: unknown): SqlMutationError {
  if (!(error instanceof QueueStorageError))
    throw error;
  const code = error.kind === 'Queue' ? error.queueError?.code : error.kind;
  return refusal(code === 'Invalid' ? 'InvalidInput' : code === 'Conflict' ? 'Conflict' : code === 'Busy' || code === 'Paused' ? 'Busy' : code === 'Capacity' ? 'TooLarge' : code === 'Closed' ? 'NotFound' : code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
}

export function legacyError(error: SqlMutationError): QueueStorageError {
  if (error.kind === 'Sql')
    return new QueueStorageError('Storage');
  const code = (error.original as CatalogError).code;
  return code === 'InvalidInput' || code === 'Conflict' || code === 'Busy' || code === 'TooLarge' ? QueueStorageError.fromQueue(new QueueError(code === 'InvalidInput' ? 'Invalid' : code === 'TooLarge' ? 'Capacity' : code)) : new QueueStorageError(code === 'NotFound' ? 'Closed' : code === 'Corrupt' ? 'Corrupt' : 'Storage');
}
