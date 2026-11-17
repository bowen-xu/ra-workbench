// Original core/ai/template_facts.rs. Fixed historical facts leave template policy in Native.
import type {Connection} from '../storage/connection.mts';
import type {TemplateInputV1} from '@research-assistant/workbench-native-sdk/analysis-workflow/template';
import type {PaperTemplateRef} from './candidate-contracts.mts';
import {paperTemplateRefId, paperTemplateRefRevision} from '@research-assistant/workbench-backend-sdk/candidate-contracts/template';
import type {AiCandidate} from './model.mts';
import {AiError} from './error.mts';
import {getCandidate} from './candidate-repository.mts';
import {findByPaper} from '../structured-resources.mts';
import {integer, text, boolean, requiredRow, type SqlRow} from './sql-values.mts';
export class TemplateFacts {
  constructor(private readonly db: Connection) {}
  async managedResources(): Promise<boolean> {return boolean(await requiredRow(this.db, "select exists(select 1 from sqlite_master where type='table' and name='structured_resources') as value", []), 'value');}
  async latestPortrait(paperId: string, kind: string): Promise<readonly [string, bigint] | null> {
    const confirmed = await this.db.get(`select d.candidate_id, d.candidate_revision from ai_review_decisions d
         join ai_candidates c on c.id = d.candidate_id
         join ai_evidence_bundles b on b.id = c.evidence_bundle_id
         where c.candidate_kind = ?2 and d.action in ('accept_unchanged', 'accept_after_edit')
           and c.validation_status = 'valid' and c.review_state != 'rejected'
           and exists(select 1 from ai_evidence_items e where e.bundle_id = b.id and e.paper_id = ?1)
           and not exists(select 1 from ai_evidence_items e where e.bundle_id = b.id and e.paper_id != ?1)
         order by d.created_at desc, d.id desc limit 1`, [paperId, kind]) as SqlRow | undefined;
    if (confirmed !== undefined) return [text(confirmed, 'candidate_id'), integer(confirmed, 'candidate_revision')];
    const row = await this.db.get(`select c.id, c.current_revision from ai_candidates c
             join ai_evidence_bundles b on b.id = c.evidence_bundle_id
             where c.candidate_kind = 'paper_portrait_v1' and c.validation_status = 'valid'
               and c.review_state in ('unreviewed', 'edited')
               and exists(select 1 from ai_evidence_items e where e.bundle_id = b.id and e.paper_id = ?1)
               and not exists(select 1 from ai_evidence_items e where e.bundle_id = b.id and e.paper_id != ?1)
             order by c.created_at desc, c.id desc limit 1`, [paperId]) as SqlRow | undefined;
    return row === undefined ? null : [text(row, 'id'), integer(row, 'current_revision')];
  }
  candidate(id: string): Promise<AiCandidate> {return getCandidate(this.db, id);}
  async legacyContent(paperId: string, reference: PaperTemplateRef): Promise<TemplateInputV1> {
    const candidate = await this.candidate(paperTemplateRefId(reference));
    return {type: 'LegacyContent', paperId, reference, currentRevision: candidate.currentRevision,
      evidence: candidate.evidenceBundle.items.map(item => ({paperId: item.paperId, currentAnchorStatus: item.currentAnchorStatus})),
      revisions: candidate.revisions.map(revision => ({revision: revision.revision, payload: revision.payload}))};
  }
  async readingTemplate(paper: string): Promise<readonly [bigint, readonly [string, bigint] | null]> {
    let reading; try {reading = await findByPaper(this.db, paper, 'structuredReading');} catch {throw new AiError('InvalidInput', '结构化阅读资源不可用');}
    return [reading.revision, reading.templateRef === null ? null : [reading.templateRef.resourceId, reading.templateRef.revision]];
  }
  async resourceRevision(reference: PaperTemplateRef): Promise<string> {
    return text(await requiredRow(this.db, "select v.content_json from structured_resource_revisions v join structured_resources r on r.id=v.resource_id where r.kind='readingTemplate' and v.resource_id=?1 and v.revision=?2", [paperTemplateRefId(reference), paperTemplateRefRevision(reference)]), 'content_json');
  }
}
