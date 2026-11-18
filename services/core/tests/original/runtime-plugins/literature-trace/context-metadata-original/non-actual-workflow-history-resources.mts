/** Exact original workflow/history wait SQL; no SQL or product modules executed. */
export const SQL = {
  "analysis_workflow_waits.rs": [
    "update structured_resources set revision=revision+1 where paper_id='paper' and kind='structuredReading'",
    "select provider_id from ai_provider_settings order by provider_id limit 1",
    "insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at) values('admission-snapshot','paper',?1,1,'old')",
    "insert into paper_analysis_workflows(id,paper_id,context_snapshot_id,status,provider_id,model_id,prompt_set_version,created_at,updated_at) values('concurrent-workflow','paper','admission-snapshot','preparing',?1,'model','v3','now','now')",
    "select (select count(*) from paper_analysis_workflows),(select count(*) from agent_paper_analysis_bindings),(select count(*) from paper_generation_conversations)"
  ],
  "analysis_history_waits.rs": [
    "select 'other'",
    "update bibliographic_items set title='Core read-wait probe' where id='paper'"
  ],
  "analysis_workflow_waits/acceptance.rs": [
    "select count(*) from ai_review_decisions",
    "update ai_candidates set review_state='rejected' where id=?1"
  ],
  "analysis_workflow_waits/citation.rs": [
    "select count(*) from ai_citation_assessments",
    "select payload_json from ai_candidate_revisions where candidate_id=?1",
    "insert into ai_candidate_revisions(id,candidate_id,revision,payload_json,payload_hash,editor_kind,source_run_id,parent_revision,change_reason,created_at) values('concurrent-revision',?1,2,?2,?3,'human',null,1,'controlled wait','now')",
    "update ai_candidates set current_revision=2 where id=?1"
  ],
  "analysis_workflow_waits/docling.rs": [
    "update bibliographic_items set title='Changed title' where id='paper'",
    "select count(*) from ai_evidence_bundles",
    "select count(*) from ai_evidence_bundles"
  ],
  "analysis_workflow_waits/matrix.rs": [
    "select (select count(*) from ai_evidence_bundles)+(select count(*) from derived_research_views)",
    "insert into evidence_matrices(id,project_id,title,paper_ids_json,dimensions_json,current_revision,created_at,updated_at) values('waiting-matrix','matrix-project','Synthetic','[\"paper\",\"matrix-second\"]','[{\"id\":\"claim\",\"label\":\"Claims\"}]',1,'now','now');",
    "update evidence_matrices set current_revision=2 where id='waiting-matrix'",
    "select count(*) from ai_runs"
  ],
  "analysis_workflow_waits/pages.rs": [
    "insert into source_anchors(id,item_id,attachment_id,content_sha256,page_index,page_label,rects_json,quote_exact,quote_prefix,quote_suffix,created_at) values('reference-anchor','paper','selected',?1,0,'1','[]','Synthetic reference.','Before. ',' After.','now')",
    "update attachment_page_texts set page_text='changed' where attachment_id='selected'",
    "select count(*) from ai_evidence_bundles",
    "select count(*) from ai_evidence_bundles"
  ],
  "analysis_workflow_waits/revision.rs": [
    "select count(*) from ai_candidate_revisions where candidate_id=?1",
    "update ai_candidates set review_state='rejected' where id=?1"
  ],
  "analysis_workflow_waits/selection.rs": [
    "update source_anchors set quote_prefix='Changed context.' where id='reference-anchor'",
    "select (select count(*) from ai_evidence_bundles)+(select count(*) from ai_evidence_items)"
  ]
} as const;
