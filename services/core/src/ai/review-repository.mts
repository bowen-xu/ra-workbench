// Original core/ai/review_repository.rs.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import {getCandidate} from './candidate-repository.mts';
import {AiError} from './error.mts';
export async function recordEvidenceInspection(connection: Connection, candidateId: string, candidateRevision: bigint, evidenceItemId: string): Promise<boolean> {
  const candidate = await getCandidate(connection, candidateId);
  if (candidate.currentRevision !== candidateRevision || !candidate.evidenceBundle.items.some(item => item.id === evidenceItemId)) throw new AiError('InvalidInput', '证据查看事件与当前候选版本不匹配');
  await connection.run(`insert into ai_evidence_inspections
         (id, candidate_id, candidate_revision, evidence_item_id, viewed_at)
         values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         on conflict(candidate_id, candidate_revision, evidence_item_id) do nothing`, [randomUUID(), candidateId, candidateRevision, evidenceItemId]);
  return true;
}
