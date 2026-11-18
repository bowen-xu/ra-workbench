// Original core/ai/citation_assessment_repository.rs. Human citation judgments retain revision/idempotency authority.
import {createHash, randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {candidatePayloadCitationReferences} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import {AiCitationAssessmentDraftSerde, type AiCandidate, type AiCitationAssessment, type AiCitationAssessmentDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import {getCandidate} from './candidate-repository.mts';
import {decodeCandidateValue, type CandidatePayload} from './candidate-schema.mts';
import {AiError} from './error.mts';
import {text, integer, requiredRow, type SqlRow} from './sql-values.mts';
const POSITIVE_RELATIONS = ['supports', 'partially_supports'], NEGATIVE_RELATIONS = ['opposes', 'unsupported'];
export function recordCitationAssessment(policy: GenerationPolicySource, connection: Connection, draft: AiCitationAssessmentDraft): Promise<AiCandidate> {return recordCitationAssessmentWith(connection, draft, candidate => currentPayload(policy, candidate));}
export async function recordCitationAssessmentWith(connection: Connection, original: AiCitationAssessmentDraft, decode: (candidate: AiCandidate) => CandidatePayload | Promise<CandidatePayload>): Promise<AiCandidate> {
  const draft = normalizeDraft(original), hash = requestHash(draft);
  const prior = await connection.get(`select candidate_id, request_hash from ai_citation_assessments
             where idempotency_key = ?1`, [draft.idempotencyKey]) as SqlRow | undefined;
  if (prior !== undefined) {if (text(prior, 'candidate_id') !== draft.candidateId || text(prior, 'request_hash') !== hash) throw new AiError('InvalidInput', '引用判断幂等键已被不同参数使用'); return getCandidate(connection, text(prior, 'candidate_id'));}
  const candidate = await getCandidate(connection, draft.candidateId);
  if (candidate.currentRevision !== draft.candidateRevision) throw new AiError('InvalidInput', '候选版本已变化，请重新判断当前引用');
  if (['accepted_unchanged', 'accepted_after_edit', 'rejected'].includes(candidate.reviewState)) throw new AiError('InvalidInput', '该候选审查已经结束');
  const payload = await decode(candidate), evidence = candidate.evidenceBundle.items.find(item => item.id === draft.evidenceItemId);
  if (evidence === undefined) throw new AiError('InvalidInput', '找不到待判断的引用');
  if (!candidatePayloadCitationReferences(payload).some(reference => reference.statementId === draft.statementId && reference.evidenceItemIds.includes(evidence.citationKey))) throw new AiError('InvalidInput', '该引用不属于指定的候选陈述');
  const current = integer(await requiredRow(connection, `select coalesce(max(assessment_revision), 0) as value from ai_citation_assessments
         where candidate_id = ?1 and candidate_revision = ?2
           and statement_id = ?3 and evidence_item_id = ?4`, [draft.candidateId, draft.candidateRevision, draft.statementId, draft.evidenceItemId]), 'value');
  if (current !== draft.expectedAssessmentRevision) throw new AiError('InvalidInput', '引用判断已产生新版本，请重新载入后再修改');
  await connection.run(`insert into ai_citation_assessments
         (id, candidate_id, candidate_revision, statement_id, evidence_item_id,
          assessment_revision, semantic_relation, rationale, idempotency_key,
          request_hash, assessed_at)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [randomUUID(), draft.candidateId, draft.candidateRevision, draft.statementId, draft.evidenceItemId, current + 1n, draft.semanticRelation, draft.rationale, draft.idempotencyKey, hash]);
  return getCandidate(connection, draft.candidateId);
}
export async function listCitationAssessments(connection: Connection, candidateId: string): Promise<AiCitationAssessment[]> {
  const rows = await connection.all(`select id, candidate_id, candidate_revision, statement_id, evidence_item_id,
                assessment_revision, semantic_relation, rationale, idempotency_key,
                assessed_at
         from ai_citation_assessments where candidate_id = ?1
         order by candidate_revision, statement_id, evidence_item_id, assessment_revision`, [candidateId]) as SqlRow[];
  return rows.map(row => ({id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'), statementId: text(row, 'statement_id'), evidenceItemId: text(row, 'evidence_item_id'), assessmentRevision: integer(row, 'assessment_revision'), semanticRelation: text(row, 'semantic_relation'), rationale: text(row, 'rationale'), idempotencyKey: text(row, 'idempotency_key'), assessedAt: text(row, 'assessed_at')}));
}
export function validateCitationReadiness(candidate: AiCandidate, payload: CandidatePayload, onlyStatementId: string | null): void {
  for (const reference of candidatePayloadCitationReferences(payload).filter(reference => reference.evidenceItemIds.length > 0 && (onlyStatementId === null || reference.statementId === onlyStatementId))) {
    let hasPositive = false;
    for (const citationKey of reference.evidenceItemIds) {
      const evidence = candidate.evidenceBundle.items.find(item => item.citationKey === citationKey); if (evidence === undefined) throw new AiError('InvalidInput', '候选引用已不可解析');
      if (['stale', 'missing'].includes(evidence.currentAnchorStatus)) throw new AiError('InvalidInput', '候选包含已失效或缺失的来源锚点');
      const latest = latestAssessment(candidate, reference.statementId, evidence.id);
      if (latest !== null) {if (NEGATIVE_RELATIONS.includes(latest.semanticRelation)) throw new AiError('InvalidInput', '候选包含被人工判断为反对或不支持的引用'); hasPositive ||= POSITIVE_RELATIONS.includes(latest.semanticRelation);}
    }
    if (!hasPositive) throw new AiError('InvalidInput', '接受前，每条候选陈述至少需要一条人工确认支持的引用');
  }
}
function latestAssessment(candidate: AiCandidate, statementId: string, evidenceItemId: string): AiCitationAssessment | null {
  let latest: AiCitationAssessment | null = null;
  for (const assessment of candidate.citationAssessments) if (assessment.candidateRevision === candidate.currentRevision && assessment.statementId === statementId && assessment.evidenceItemId === evidenceItemId && (latest === null || assessment.assessmentRevision >= latest.assessmentRevision)) latest = assessment;
  return latest;
}
function currentPayload(policy: GenerationPolicySource, candidate: AiCandidate): CandidatePayload {const [value, keys] = currentPayloadSource(candidate); return decodeCandidateValue(policy, value, new Set(keys));}
export function currentPayloadSource(candidate: AiCandidate): readonly [JsonValue, string[]] {
  const revision = candidate.revisions.find(value => value.revision === candidate.currentRevision); if (revision === undefined) throw new AiError('InvalidInput', '找不到候选当前版本');
  return [structuredClone(revision.payload), candidate.evidenceBundle.items.map(item => item.citationKey)];
}
function normalizeDraft(input: AiCitationAssessmentDraft): AiCitationAssessmentDraft {
  const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''), draft = {...input, statementId: trim(input.statementId), rationale: trim(input.rationale), idempotencyKey: trim(input.idempotencyKey)};
  if (draft.candidateRevision < 1n || draft.expectedAssessmentRevision < 0n || draft.statementId === '' || Buffer.byteLength(draft.statementId) > 160 || draft.evidenceItemId === '' || [...draft.rationale].length > 2000 || draft.idempotencyKey === '' || Buffer.byteLength(draft.idempotencyKey) > 200 || !['supports', 'partially_supports', 'context_only', 'opposes', 'unsupported', 'uncertain'].includes(draft.semanticRelation)) throw new AiError('InvalidInput', '引用判断参数无效');
  return draft;
}
function requestHash(draft: AiCitationAssessmentDraft): string {try {return createHash('sha256').update(AiCitationAssessmentDraftSerde.encode(draft)).digest('hex');} catch {throw new AiError('InvalidInput', '无法规范化引用判断');}}
