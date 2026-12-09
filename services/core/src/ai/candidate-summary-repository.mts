// Retained read projection for active candidate reads until step 6.5c retires legacy generators.
import type {Connection} from '../storage/connection.mts';
import type {AiCandidateSummaryVersion} from './model.mts';
import {text, integer, optionalText, type SqlRow} from './sql-values.mts';
export async function listSummaryVersions(connection: Connection, candidateId: string): Promise<AiCandidateSummaryVersion[]> {
  return (await connection.all(`select id, candidate_id, candidate_revision, version, summary_text,
                source_kind, is_selected, created_at, discarded_at
         from ai_candidate_summary_versions
         where candidate_id = ?1
         order by candidate_revision, version`, [candidateId]) as SqlRow[]).map(row => ({
    id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'),
    version: integer(row, 'version'), summary: text(row, 'summary_text'), sourceKind: text(row, 'source_kind'),
    isSelected: integer(row, 'is_selected') === 1n, createdAt: text(row, 'created_at'), discardedAt: optionalText(row, 'discarded_at'),
  }));
}
