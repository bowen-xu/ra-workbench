// Original core/ai/attention_feedback_repository.rs.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {AiAttentionFeedback, AiAttentionFeedbackDraft} from './model.mts';
import type {CandidatePayload} from './candidate-schema.mts';
import {decodeCandidateValue} from './candidate-schema.mts';
import {getCandidate} from './candidate-repository.mts';
import {AiError} from './error.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export async function recordAttentionFeedback(policy: GenerationPolicySource, connection: Connection, draft: AiAttentionFeedbackDraft): Promise<AiAttentionFeedback> {
  validateDraft(draft); const existing = await feedbackByKey(connection, draft.idempotencyKey);
  if (existing !== null) {
    if (existing.candidateId !== draft.candidateId || existing.candidateRevision !== draft.candidateRevision || existing.suggestionId !== draft.suggestionId || existing.feedbackKind !== draft.feedbackKind || existing.note !== trim(draft.note)) throw new AiError('InvalidInput', '注意力反馈幂等键已用于不同参数');
    return existing;
  }
  const candidate = await getCandidate(connection, draft.candidateId);
  if (candidate.currentRevision !== draft.candidateRevision) throw new AiError('InvalidInput', '候选版本已变化，请在当前版本重新反馈');
  const revision = candidate.revisions.find(value => value.revision === draft.candidateRevision); if (revision === undefined) throw new AiError('InvalidInput', '找不到候选版本');
  const keys = new Set(candidate.evidenceBundle.items.map(item => item.citationKey)), payload = decodeCandidateValue(policy, revision.payload, keys);
  if (!suggestionIds(payload).has(draft.suggestionId)) throw new AiError('InvalidInput', '注意力反馈目标不属于当前候选');
  const id = randomUUID();
  await connection.run(`insert into ai_attention_feedback
         (id, candidate_id, candidate_revision, suggestion_id, feedback_kind, note,
          idempotency_key, created_at)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [id, draft.candidateId, draft.candidateRevision, draft.suggestionId, draft.feedbackKind, trim(draft.note), draft.idempotencyKey]);
  return feedbackById(connection, id);
}
export async function listAttentionFeedback(connection: Connection, candidateId: string): Promise<AiAttentionFeedback[]> {
  const rows = await connection.all(`select id from ai_attention_feedback
             where candidate_id = ?1 order by rowid`, [candidateId]) as SqlRow[], result: AiAttentionFeedback[] = [];
  for (const row of rows) result.push(await feedbackById(connection, text(row, 'id'))); return result;
}
function validateDraft(draft: AiAttentionFeedbackDraft): void {
  if (!['useful', 'not_useful', 'dismissed'].includes(draft.feedbackKind) || trim(draft.suggestionId) === '' || trim(draft.suggestionId) !== draft.suggestionId || Buffer.byteLength(draft.suggestionId) > 80
    || [...draft.note].length > 1000 || trim(draft.idempotencyKey) === '' || trim(draft.idempotencyKey) !== draft.idempotencyKey || Buffer.byteLength(draft.idempotencyKey) > 200) throw new AiError('InvalidInput', '注意力反馈参数无效');
}
function suggestionIds(payload: CandidatePayload): Set<string> {
  if ('PaperPortrait' in payload) return new Set(payload.PaperPortrait.claims.map(value => value.id));
  if ('Selection' in payload) return new Set(payload.Selection.statements.map(value => value.id));
  if ('PaperOverview' in payload) return new Set(payload.PaperOverview.fields.flatMap(value => value.statements.map(value => value.id)));
  if ('PaperConceptMap' in payload) return new Set([...payload.PaperConceptMap.concepts, ...payload.PaperConceptMap.relations].map(value => value.id));
  if ('ConceptSuggestion' in payload) return new Set(payload.ConceptSuggestion.suggestions.map(value => value.id));
  if ('DefinitionSuggestion' in payload) return new Set(payload.DefinitionSuggestion.suggestions.map(value => value.id));
  if ('RelationSuggestion' in payload) return new Set(payload.RelationSuggestion.suggestions.map(value => value.id));
  if ('AttentionSuggestion' in payload) return new Set(payload.AttentionSuggestion.suggestions.map(value => value.id));
  if ('DerivedResearchView' in payload) return new Set(payload.DerivedResearchView.items.map(value => value.id));
  return new Set();
}
async function feedbackByKey(connection: Connection, key: string): Promise<AiAttentionFeedback | null> {
  const row = await connection.get('select id from ai_attention_feedback where idempotency_key = ?1', [key]) as SqlRow | undefined; return row === undefined ? null : feedbackById(connection, text(row, 'id'));
}
async function feedbackById(connection: Connection, id: string): Promise<AiAttentionFeedback> {
  const row = await connection.get(`select id, candidate_id, candidate_revision, suggestion_id, feedback_kind,
                    note, idempotency_key, created_at
             from ai_attention_feedback where id = ?1`, [id]) as SqlRow | undefined;
  if (row === undefined) throw new AiError('InvalidInput', '找不到注意力反馈');
  return {id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'), suggestionId: text(row, 'suggestion_id'), feedbackKind: text(row, 'feedback_kind'), note: text(row, 'note'), idempotencyKey: text(row, 'idempotency_key'), createdAt: text(row, 'created_at')};
}
