// Original core/ai/evidence_repository.rs. Frozen evidence and current anchor status remain distinct.
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {AiEvidenceBundle, AiEvidencePreview, AiEvidenceItem} from './model.mts';
import {AiError} from './error.mts';
import {text, optionalText, integer, type SqlRow} from './sql-values.mts';
export function previewSelectionEvidence(policy: GenerationPolicySource, connection: Connection, anchorId: string): Promise<readonly AiEvidencePreview[]> {return policy.evidencePreview(connection, {Selection: anchorId});}
export function persistSelectionEvidence(policy: GenerationPolicySource, connection: Connection, runId: string): Promise<AiEvidenceBundle> {return policy.evidencePersist(connection, 'Selection', runId);}
export async function loadBundle(connection: Connection, bundleId: string): Promise<AiEvidenceBundle> {
  const header = await connection.get(`select id, run_id, scope_hash, retrieval_config_version, validation_status, created_at
             from ai_evidence_bundles where id = ?1`, [bundleId]) as SqlRow | undefined;
  if (header === undefined) throw new AiError('InvalidInput', '找不到 AI 证据包');
  const rows = await connection.all(`select e.id, e.citation_key, e.ordinal, e.anchor_id, e.paper_id, e.paper_title,
                e.attachment_id, e.content_sha256, e.page_index, e.page_label, e.quote_exact,
                e.quote_prefix, e.quote_suffix, e.context_text, e.relation_kind,
                e.validation_status,
                case
                    when s.id is null or a.id is null then 'missing'
                    when s.item_id <> e.paper_id
                      or s.attachment_id <> e.attachment_id
                      or s.content_sha256 <> e.content_sha256
                      or a.content_sha256 <> e.content_sha256
                      or s.page_index <> e.page_index
                      or coalesce(s.page_label, '') <> coalesce(e.page_label, '')
                      or s.quote_exact <> e.quote_exact
                      or s.quote_prefix <> e.quote_prefix
                      or s.quote_suffix <> e.quote_suffix then 'stale'
                    when json_array_length(s.rects_json) = 0 then 'page_level'
                    else 'exact'
                end as current_anchor_status,
                e.created_at
         from ai_evidence_items e
         left join source_anchors s on s.id = e.anchor_id
         left join attachments a on a.id = s.attachment_id
         where e.bundle_id = ?1 order by e.ordinal`, [bundleId]) as SqlRow[];
  const items: AiEvidenceItem[] = rows.map(row => ({id: text(row, 'id'), citationKey: text(row, 'citation_key'), ordinal: integer(row, 'ordinal'), anchorId: text(row, 'anchor_id'), paperId: text(row, 'paper_id'), paperTitle: text(row, 'paper_title'), attachmentId: text(row, 'attachment_id'), contentSha256: text(row, 'content_sha256'), pageIndex: integer(row, 'page_index'), pageLabel: optionalText(row, 'page_label'), quoteExact: text(row, 'quote_exact'), quotePrefix: text(row, 'quote_prefix'), quoteSuffix: text(row, 'quote_suffix'), contextText: text(row, 'context_text'), relationKind: text(row, 'relation_kind'), validationStatus: text(row, 'validation_status'), currentAnchorStatus: text(row, 'current_anchor_status'), createdAt: text(row, 'created_at')}));
  return {id: text(header, 'id'), runId: text(header, 'run_id'), scopeHash: text(header, 'scope_hash'), retrievalConfigVersion: text(header, 'retrieval_config_version'), validationStatus: text(header, 'validation_status'), createdAt: text(header, 'created_at'), items};
}
