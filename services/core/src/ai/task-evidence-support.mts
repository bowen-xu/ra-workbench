// Original core/ai/task_evidence_support.rs. Fixed facts and evidence publication borrow the caller's owner.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {AnchorEvidence, AttachmentEvidence} from '@research-assistant/workbench-backend-sdk/generation/evidence';
import type {AiEvidenceBundle, AiMatrixSynthesisContext} from './model.mts';
import {AiError} from './error.mts';
import {loadBundle} from './evidence-repository.mts';
import {loadMatrixSynthesisContext} from './matrix-synthesis-context-repository.mts';
import {text, optionalText, integer, type SqlRow} from './sql-values.mts';
export type {AnchorEvidence, AttachmentEvidence};
export type {AiEvidenceBundle, AiEvidencePreview, AiMatrixSynthesisContext, AiMatrixSynthesisContextDraft, AiScopeItem} from './model.mts';
export {persistMatrixEvidence} from './matrix-evidence-storage.mts';
export {persistPageEvidence} from './page-evidence-storage.mts';
export {persistSelectionEvidence} from './selection-evidence-storage.mts';
export type TaskEvidenceKind = 'Selection' | 'Pages' | 'Matrix';
export type TaskEvidencePreview = {readonly Selection: string} | {readonly Pages: string} | {readonly Matrix: readonly string[]};
export class TaskEvidenceFacts {
  constructor(private readonly db: Connection) {}
  async anchor(id: string): Promise<AnchorEvidence | null> {
    const row = await this.db.get(`select s.id, s.item_id, b.title, s.attachment_id, s.content_sha256,
                    s.page_index, s.page_label, s.quote_exact, s.quote_prefix, s.quote_suffix
             from source_anchors s
             join attachments a on a.id = s.attachment_id and a.content_sha256 = s.content_sha256
             join bibliographic_items b on b.id = s.item_id
             where s.id = ?1`, [id]) as SqlRow | undefined;
    return row === undefined ? null : {anchorId: text(row, 'id'), paperId: text(row, 'item_id'), paperTitle: text(row, 'title'), attachmentId: text(row, 'attachment_id'), contentSha256: text(row, 'content_sha256'), pageIndex: integer(row, 'page_index'), pageLabel: optionalText(row, 'page_label'), quoteExact: text(row, 'quote_exact'), quotePrefix: text(row, 'quote_prefix'), quoteSuffix: text(row, 'quote_suffix')};
  }
  async attachment(id: string): Promise<AttachmentEvidence | null> {
    const row = await this.db.get(`select a.item_id, b.title, a.content_sha256, coalesce(j.state, '') as state
             from attachments a join bibliographic_items b on b.id = a.item_id
             left join full_text_index_jobs j on j.attachment_id = a.id
             where a.id = ?1`, [id]) as SqlRow | undefined;
    return row === undefined ? null : {paperId: text(row, 'item_id'), paperTitle: text(row, 'title'), contentSha256: text(row, 'content_sha256'), indexState: text(row, 'state')};
  }
  async existingBundle(run: string): Promise<string | null> {const row = await this.db.get('select id from ai_evidence_bundles where run_id = ?1', [run]) as SqlRow | undefined; return row === undefined ? null : text(row, 'id');}
  loadBundle(id: string): Promise<AiEvidenceBundle> {return loadBundle(this.db, id);}
  async selectionScope(run: string): Promise<readonly [string, string]> {
    const row = await this.db.get(`select r.scope_hash, s.object_id from ai_runs r
         join ai_scope_items s on s.run_id = r.id
         where r.id = ?1 and r.task_kind in ('selection_explanation', 'reference_extraction')
           and s.item_kind = 'anchor' and s.ordinal = 0`, [run]) as SqlRow | undefined;
    if (row === undefined) throw new AiError('InvalidInput', 'AI 锚点任务缺少原文来源'); return [text(row, 'scope_hash'), text(row, 'object_id')];
  }
  async pagesScope(run: string): Promise<readonly [string, readonly (readonly [string, string])[]]> {
    const rows = await this.db.all(`select r.scope_hash, s.object_id, s.content_sha256
         from ai_runs r join ai_scope_items s on s.run_id = r.id
         where r.id = ?1 and r.task_kind in (
             'paper_overview', 'paper_concept_map', 'paper_suggestions', 'paper_profile_classification'
         ) and s.item_kind = 'attachment'
           and (r.task_kind = 'paper_profile_classification' or s.ordinal = 0)
         order by s.ordinal`, [run]) as SqlRow[];
    if (rows.length === 0) throw new AiError('InvalidInput', '论文阅读运行缺少 PDF 附件范围'); return [text(rows[0]!, 'scope_hash'), rows.map(row => [text(row, 'object_id'), text(row, 'content_sha256')] as const)];
  }
  async pageTexts(attachment: string): Promise<readonly (readonly [bigint, string])[]> {
    return (await this.db.all(`select page_index, page_text from attachment_page_texts
         where attachment_id = ?1 and length(trim(page_text)) > 0 order by page_index`, [attachment]) as SqlRow[]).map(row => [integer(row, 'page_index'), text(row, 'page_text')] as const);
  }
  async matrixScopeHash(run: string): Promise<string> {const row = await this.db.get("select scope_hash from ai_runs\n             where id = ?1 and task_kind = 'matrix_synthesis'", [run]) as SqlRow | undefined; if (row === undefined) throw new AiError('InvalidInput', '多文献综合运行不存在'); return text(row, 'scope_hash');}
  matrixContext(run: string): Promise<AiMatrixSynthesisContext | null> {return loadMatrixSynthesisContext(this.db, run);}
  async frozenAnchorHash(run: string, anchor: string): Promise<string | null> {
    const row = await this.db.get(`select content_sha256 from ai_scope_items
                 where run_id = ?1 and item_kind = 'anchor' and object_id = ?2`, [run, anchor]) as SqlRow | undefined;
    return row === undefined ? null : optionalText(row, 'content_sha256');
  }
}
export interface EvidenceItemInsert {readonly bundle: string; readonly citationKey: string; readonly ordinal: bigint; readonly source: AnchorEvidence; readonly context: string; readonly relation: string}
export class TaskEvidenceJournal {
  constructor(private readonly tx: Connection) {}
  async appendBundle(id: string, run: string, scope: string, config: string): Promise<void> {
    await this.tx.run(`insert into ai_evidence_bundles
         (id, run_id, scope_hash, retrieval_config_version, validation_status, created_at)
         values (?1, ?2, ?3, ?4, 'valid', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [id, run, scope, config]);
  }
  async appendItem(row: EvidenceItemInsert): Promise<void> {
    const source = row.source;
    await this.tx.run(`insert into ai_evidence_items
             (id, bundle_id, citation_key, ordinal, anchor_id, paper_id, paper_title,
              attachment_id, content_sha256, page_index, page_label, quote_exact,
              quote_prefix, quote_suffix, context_text, relation_kind, validation_status,
              created_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                     ?14, ?15, ?16, 'valid', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [randomUUID(), row.bundle, row.citationKey, row.ordinal, source.anchorId, source.paperId, source.paperTitle, source.attachmentId, source.contentSha256, source.pageIndex, source.pageLabel, source.quoteExact, source.quotePrefix, source.quoteSuffix, row.context, row.relation]);
  }
}
