// Original core/ai/suggestion_context_repository.rs.
import type {Connection} from '../storage/connection.mts';
import {SUGGESTION_CANDIDATE_KINDS} from '@research-assistant/workbench-backend-sdk/generation';
import {AiError} from './error.mts';
import {text, type SqlRow} from './sql-values.mts';
export {SUGGESTION_CANDIDATE_KINDS};
export async function insertSuggestionContext(tx: Connection, runId: string, candidateKind: string): Promise<void> {
  if (!SUGGESTION_CANDIDATE_KINDS.includes(candidateKind)) throw new AiError('InvalidInput', 'AI 建议候选类型无效');
  await tx.run(`insert into ai_suggestion_run_contexts (run_id, candidate_kind, created_at)
         values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [runId, candidateKind]);
}
export async function loadSuggestionContext(connection: Connection, runId: string): Promise<string | null> {
  const row = await connection.get('select candidate_kind from ai_suggestion_run_contexts where run_id = ?1', [runId]) as SqlRow | undefined;
  return row === undefined ? null : text(row, 'candidate_kind');
}
