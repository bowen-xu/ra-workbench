// Original repository/legacy_ai_runs.rs, c54f796: compatibility identity mapping and observational run reconciliation.
import { v4 as newUuid, parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import type { TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { Connection } from '../../storage/connection.mts';
import type { DatabaseGuard } from '../../data-interface/database.mts';
import { readTurnOutcome } from './projection.mts';
import { finishReconciledRunGuarded } from '../../ai/index.mts';

export interface Binding {
  readonly ai_run_id: string;
  readonly conversation_id: ConversationId;
  readonly request_id: string;
  readonly candidate_id: string | null;
  readonly terminal_status: string | null;
}

export function insertIn(db: Connection, aiRun: string, task: string): Promise<Binding> {
  return insertInWithIds(db, aiRun, task, newUuid(), newUuid());
}

export async function insertInWithIds(db: Connection, aiRun: string, task: string, conversation: string, request: string): Promise<Binding> {
  await db.run('insert into agent_conversations(id,title) values(?1,?2)', [conversation, `AI ${task}`]);
  return insertExistingIn(db, aiRun, task, conversation, request);
}

export async function insertExistingIn(db: Connection, aiRun: string, task: string, conversation: string, request: string): Promise<Binding> {
  await db.run('insert into agent_legacy_ai_run_bindings(ai_run_id,conversation_id,request_id,task_kind) values(?1,?2,?3,?4)', [aiRun, conversation, request, task]);
  return {
    ai_run_id: aiRun,
    conversation_id: conversation as ConversationId,
    request_id: request,
    candidate_id: null,
    terminal_status: null,
  };
}
const uuid = (value: unknown): string => {
  try {
    return stringifyUuid(parseUuid(String(value)));
  } catch {
    throw new Error('InvalidQuery');
  }
};

export async function read(db: Connection, aiRun: string): Promise<Binding | null> {
  const row = await db.get('select conversation_id,request_id,candidate_id,terminal_status from agent_legacy_ai_run_bindings where ai_run_id=?1', [aiRun]);
  return row === undefined ? null : {
    ai_run_id: aiRun,
    conversation_id: uuid(row.conversation_id) as ConversationId,
    request_id: uuid(row.request_id),
    candidate_id: row.candidate_id === null ? null : String(row.candidate_id),
    terminal_status: row.terminal_status === null ? null : String(row.terminal_status),
  };
}

export async function startupTargets(db: Connection): Promise<readonly (readonly [string, string])[]> {
  if (!(await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_legacy_ai_run_bindings') as present"))?.present) {
    return [];
  }
  const rows = await db.all("select binding.ai_run_id,binding.candidate_id,submission.turn_id,binding.conversation_id,exists(select 1 from ai_run_stages stage where stage.run_id=binding.ai_run_id and stage.stage_kind='validating' and stage.status='failed') as validation_failed from agent_legacy_ai_run_bindings binding join agent_submissions submission on submission.conversation_id=binding.conversation_id and submission.request_id=binding.request_id join ai_runs run on run.id=binding.ai_run_id where run.status in ('queued','resolving_scope','retrieving','extracting_evidence','generating','validating')");
  const targets: (readonly [string, string])[] = [];
  for (const row of rows) {
    const run = uuid(row.ai_run_id);
    const turn = uuid(row.turn_id);
    const conversation = uuid(row.conversation_id);
    const outcome = await readTurnOutcome(db, conversation as ConversationId, turn);
    if (outcome === null)
      continue;
    const status = statusForOutcome(outcome, row.candidate_id !== null, Boolean(row.validation_failed));
    if (status !== null)
      targets.push([run, status]);
  }
  return targets;
}

export async function reconcileOnStartupGuarded(guard: DatabaseGuard): Promise<bigint> {
  const targets = await startupTargets(guard.raw);
  for (const [run, status] of targets) {
    await finishReconciledRunGuarded(guard, run, status);
  }
  return BigInt(targets.length);
}

export function statusForOutcome(outcome: TurnOutcome, hasCandidate: boolean, validationFailed: boolean): string | null {
  switch (outcome) {
    case 'completed': return hasCandidate ? 'needs_review' : validationFailed ? 'failed' : null;
    case 'failed': return 'failed';
    case 'canceled': return 'canceled';
    case 'interrupted': return 'partial';
  }
}
