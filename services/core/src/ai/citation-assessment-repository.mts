// Retained read projection for active candidate reads until step 6.5c retires legacy generators.
import type {Connection} from '../storage/connection.mts';
import type {AiCitationAssessment} from './model.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
export async function listCitationAssessments(connection: Connection, candidateId: string): Promise<AiCitationAssessment[]> {
  const rows = await connection.all(`select id, candidate_id, candidate_revision, statement_id, evidence_item_id,
                assessment_revision, semantic_relation, rationale, idempotency_key,
                assessed_at
         from ai_citation_assessments where candidate_id = ?1
         order by candidate_revision, statement_id, evidence_item_id, assessment_revision`, [candidateId]) as SqlRow[];
  return rows.map(row => ({
    id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'),
    statementId: text(row, 'statement_id'), evidenceItemId: text(row, 'evidence_item_id'),
    assessmentRevision: integer(row, 'assessment_revision'), semanticRelation: text(row, 'semantic_relation'),
    rationale: text(row, 'rationale'), idempotencyKey: text(row, 'idempotency_key'), assessedAt: text(row, 'assessed_at'),
  }));
}
