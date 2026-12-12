// Original input_queue/preview_prepare.rs, c54f796: ordinary preparation facts; Data owns commit.
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { QueueError } from '@research-assistant/agent-core/input-queue';
import { SubmissionError } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../../storage/connection.mts';
import { SqlMutationError } from '../../../data-interface/sql-immediate/types.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import type { ContextNeed, WorkspaceContextReader } from '../../workspace-context.mts';
import type { WorkspaceContextError } from '../../workspace-context.mts';
import * as workspaceSubmission from '../../workspace-submission.mts';
import * as grants from '../../skills/steering.mts';
import * as submissions from '../submissions.mts';
import { SqlRepositoryError } from '../sql-error.mts';
import { Snapshot, load, QueueStorageError } from '../input-queue.mts';
import { requireUnclaimed } from './handoff-guard.mts';
import { prepareResolvedPreviewIn } from './preview.mts';
import { domain } from './cancel-preview.mts';
import { command, type QueuePreviewPrepareIntent, type QueuePreviewPrepareSource, type QueuePreviewPrepared } from './preview-prepare/types.mts';

export * from './preview-prepare/types.mts';
export type Preparation = {
  readonly kind: 'Missing' | 'Legacy';
} | {
  readonly kind: 'Prepared';
  readonly value: QueuePreviewPrepared;
};

export class PrepareError extends Error {
  constructor(readonly kind: 'Mutation' | 'Materialization' | 'Grants', readonly original?: unknown) {
    super(kind, original === undefined ? undefined : { cause: original });
  }
}
const refusal = (code: CatalogError['code']) => new SqlMutationError('Domain', new CatalogError(code));

export async function authorize(db: Connection, intent: QueuePreviewPrepareIntent): Promise<void> {
  try {
    await workspaceSubmission.checkBinding(db, intent.conversationId, intent.resourceId);
  } catch (cause) {
    throw writing(cause);
  }
}

async function ordinary(db: Connection, intent: QueuePreviewPrepareIntent): Promise<void> {
  let value;
  try {
    value = await workspaceSubmission.readCompactionRevisionIn(db, intent.conversationId, intent.requestId);
  } catch (cause) {
    throw writing(cause);
  }
  if (value !== null)
    throw refusal('Conflict');
}

export async function readIn(db: Connection, intent: QueuePreviewPrepareIntent): Promise<Preparation> {
  const expected = command(intent);
  await ordinary(db, intent);
  try {
    const prior = await db.get('select conversation_id,command_json,result_json from agent_input_queue_receipts where request_id=?1', [intent.requestId]);
    if (prior === undefined) {
      const row = await db.get('select exists(select 1 from agent_submissions where request_id=?1) or exists(select 1 from agent_input_queue_previews where request_id=?1) or exists(select 1 from agent_queue_submission_origins where request_id=?1) as present', [intent.requestId]);
      return { kind: row?.present ? 'Legacy' : 'Missing' };
    }
    if (prior.conversation_id !== intent.conversationId || prior.command_json !== expected) {
      throw refusal('Conflict');
    }
    let queue;
    try {
      queue = Snapshot.decode(String(prior.result_json), intent.conversationId);
    } catch (cause) {
      throw domain(cause);
    }
    let record;
    try {
      record = await submissions.read(db, intent.conversationId, intent.requestId);
    } catch (cause) {
      throw submission(cause as SubmissionError);
    }
    if (record === null)
      throw refusal('Corrupt');
    try {
      workspaceSubmission.validateScope(record, intent.resourceId);
    } catch {
      throw refusal('Corrupt');
    }
    const linked = (await db.get('select exists(select 1 from agent_queue_submission_origins where conversation_id=?1 and request_id=?2 and input_id=?3) as present', [intent.conversationId, intent.requestId, intent.inputId]))?.present;
    const head = queue.nextInput();
    if (!linked || queue.revision() !== intent.expectedQueueRevision + 1n || queue.preparing() !== intent.inputId || queue.paused() || head?.id !== intent.inputId || head.text !== record.input.text) {
      throw refusal('Corrupt');
    }
    return { kind: 'Prepared', value: { record, queue } };
  } catch (cause) {
    throw cause instanceof SqlMutationError ? cause : new SqlMutationError('Sql', cause);
  }
}

export async function requireFresh(db: Connection, intent: QueuePreviewPrepareIntent): Promise<void> {
  try {
    await requireUnclaimed(db, intent.conversationId, intent.inputId);
  } catch (cause) {
    if (cause instanceof SqlRepositoryError) {
      throw cause.kind === 'Sql' ? new SqlMutationError('Sql', cause.original) : domain(cause.original as QueueStorageError);
    }
    throw cause;
  }
  let queue;
  try {
    queue = await load(db, intent.conversationId);
  } catch (cause) {
    throw domain(cause);
  }
  if (queue.nextInput()?.id !== intent.inputId)
    throw refusal('Conflict');
  try {
    queue.apply(intent.expectedQueueRevision, { kind: 'prepare', id: intent.inputId });
  } catch (cause) {
    throw domain(QueueStorageError.fromQueue(cause as QueueError));
  }
  let row;
  try {
    row = await db.get('select exists(select 1 from agent_input_queue_previews where input_id=?1) as present', [intent.inputId]);
  } catch (cause) {
    throw new SqlMutationError('Sql', cause);
  }
  if (row?.present)
    throw refusal('Conflict');
}

export async function prepareIn(db: Connection, intent: QueuePreviewPrepareIntent, source: QueuePreviewPrepareSource): Promise<QueuePreviewPrepared> {
  try {
    return await prepareWithContextIn(db, intent, source, null);
  } catch (flow) {
    if (flow instanceof Flow && flow.value.kind === 'fail') {
      throw flow.value.failure.error;
    }
    throw new Error('static queue preparation cannot pause for Native', { cause: flow });
  }
}

export async function prepareWithContextIn(db: Connection, intent: QueuePreviewPrepareIntent, source: QueuePreviewPrepareSource, workspaceReader: WorkspaceContextReader | null): Promise<QueuePreviewPrepared> {
  try {
    const encoded = command(intent);
    if (source.request.conversationId !== intent.conversationId || source.request.requestId !== intent.requestId || source.request.context.resourceId !== intent.resourceId) {
      throw new PrepareError('Mutation', refusal('InvalidInput'));
    }
    try {
      await requireFresh(db, intent);
    } catch (cause) {
      throw new PrepareError('Mutation', cause);
    }
    const original = structuredClone(source.request.userInput);
    let input;
    try {
      input = await workspaceSubmission.materializeSubmissionWithContext(db, source.store, source.request, source.model, workspaceReader, source.confirmed);
    } catch (flow) {
      if (flow instanceof Flow) {
        throw flow.mapError(cause => new PrepareError('Materialization', cause));
      }
      throw flow;
    }
    if (input.context.length === 0) {
      throw new PrepareError('Materialization', new workspaceSubmission.WorkspaceSubmissionError('Context', 'invalidInput'));
    }
    let pair;
    try {
      pair = await prepareResolvedPreviewIn(db, intent.conversationId, intent.requestId, intent.expectedQueueRevision, intent.inputId, input, original);
    } catch (cause) {
      throw new PrepareError('Mutation', domain(cause));
    }
    const [record, queue] = pair;
    try {
      await grants.freezeGrants(db, source.store, record);
    } catch {
      throw new PrepareError('Grants');
    }
    let json;
    try {
      json = Snapshot.encode(queue);
    } catch (cause) {
      throw new PrepareError('Mutation', domain(cause));
    }
    try {
      await db.run('insert into agent_input_queue_receipts(request_id,conversation_id,command_json,result_json) values(?1,?2,?3,?4)', [intent.requestId, intent.conversationId, encoded, json]);
    } catch (cause) {
      throw new PrepareError('Mutation', new SqlMutationError('Sql', cause));
    }
    return { record, queue };
  } catch (cause) {
    if (cause instanceof Flow)
      throw cause;
    throw Flow.original(cause instanceof PrepareError ? cause : new PrepareError('Mutation', cause));
  }
}

export function submission(cause: unknown): SqlMutationError {
  if (!(cause instanceof SubmissionError))
    throw cause;
  return refusal(cause.code === 'Conflict' ? 'Conflict' : cause.code === 'InvalidInput' ? 'InvalidInput' : cause.code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
}

export function writing(cause: unknown): SqlMutationError {
  if (!(cause instanceof workspaceSubmission.WorkspaceSubmissionError)) {
    throw cause;
  }
  if (cause.kind === 'Input' && !(cause.original instanceof SubmissionError)) {
    throw cause;
  }
  return cause.kind === 'Unbound' ? refusal('NotFound') : cause.kind === 'Input' ? submission(cause.original) : refusal('Unavailable');
}
