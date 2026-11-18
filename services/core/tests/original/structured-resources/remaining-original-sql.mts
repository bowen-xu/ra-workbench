/** Exact SQL literal bytes from original Structured Resources tests; no SQL executes at import. */
const resources = {
  "base": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Test','now','now')",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Test','now','now')"
  ],
  "history": [],
  "persistence": [
    "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,scope_hash,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('owned-run','paper_overview','needs_review','fixture-generation','fixture-v1','v1','v1',1,?1,1000,1000,5000,'now','now')",
    "insert into ai_resource_template_runs(run_id,paper_id,template_id,template_revision,selection_revision,template_json) values('owned-run','paper',?1,?2,1,'{}')",
    "update bibliographic_items set trashed_at='now' where id='paper'",
    "select count(*) from structured_paper_template_owners where template_id=?1",
    "delete from bibliographic_items where id='paper'",
    "select count(*) from {table} where resource_id=?1",
    "select count(*) from ai_resource_template_runs where run_id='owned-run'",
    "pragma foreign_key_check",
    "select count(*) from structured_resource_write_intents where request_id='resume-intent'",
    "create trigger reject_test_receipt before insert on structured_resource_receipts when new.request_id='fail-publish' begin select raise(abort,'injected publication failure');end;",
    "drop trigger reject_test_receipt;"
  ],
  "profiles": [
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'paper.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'paper.pdf','now')",
    "insert into paper_reading_profile_selections(paper_id,profile_refs_json,revision,created_at,updated_at) values('paper',?1,2,'now','now')",
    "insert into structured_reading_units(id,paper_id,unit_kind,title,body,epistemic_role,created_at,updated_at) values('argument-unit','paper','argument','论证','既有人工论证正文。','hypothesis','now','now')",
    "insert into paper_reading_profile_selections(paper_id,profile_refs_json,revision,created_at,updated_at) values('paper',?1,1,'now','now')"
  ],
  "provenance": [
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?1,'application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'paper.pdf','now')",
    "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,raw_response,created_at,finished_at) values('parse','paper','attachment',?1,'fixture','success','success','{}','now','now')",
    "insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at) values('snapshot','paper',?1,1,'now')",
    "insert into paper_context_items(snapshot_id,context_item_id,attachment_id,content_sha256,parse_run_id,raw_ref,item_kind,page_index,regions_json,text_content,created_at) values('snapshot','P1-T1','attachment',?1,'parse','text-1','text',0,'[]','Original frozen text.','now')",
    "update attachments set content_sha256=?1 where id='attachment'",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'paper.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'paper.pdf','now')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'paper.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'paper.pdf','now')",
    "insert into structured_reading_units(id,paper_id,unit_kind,title,body,epistemic_role,created_at,updated_at) values('free-unit','paper','other','自由正文','不应丢弃的自由人工正文。','working_note','now','now')",
    "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,scope_hash,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values(?1,'paper_overview','needs_review','fixture-generation','fixture-v1','v1','v1',1,?2,1000,1000,5000,?1,?1)",
    "insert into source_anchors(id,item_id,attachment_id,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,created_at) values(?1,'paper','attachment',?2,0,'[]',?3,'','','now')",
    "insert into ai_evidence_bundles(id,run_id,scope_hash,retrieval_config_version,validation_status,created_at) values(?1,?1,?2,'v1','valid','now')",
    "insert into ai_evidence_items(id,bundle_id,citation_key,ordinal,anchor_id,paper_id,paper_title,attachment_id,content_sha256,page_index,quote_exact,context_text,relation_kind,validation_status,created_at) values(?1,?1,'P1-T1',0,?1,'paper','Test','attachment',?2,0,?3,?3,'context','valid','now')",
    "insert into ai_candidates(id,run_id,evidence_bundle_id,candidate_kind,schema_version,original_payload_hash,validation_status,created_at,updated_at) values(?1,?1,?1,?3,1,?2,'valid',?1,?1)",
    "insert into ai_candidate_revisions(id,candidate_id,revision,payload_json,payload_hash,editor_kind,source_run_id,created_at) values(?1,?1,1,?2,?3,'ai',?1,'now')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'paper.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'paper.pdf','now')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'aa/paper.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'paper.pdf','now')",
    "select json_extract(payload_json,'$.fields[0].statements[0].id') from ai_candidate_revisions where candidate_id='candidate-a'"
  ],
  "review": [],
  "startup": [
    "insert into structured_reading_units(id,paper_id,unit_kind,title,body,epistemic_role,created_at,updated_at) values(?1,?2,'research_question','问题','原先的人工正文。','question','now','now')",
    "create trigger fail_startup_test before insert on structured_resource_legacy_versions when new.legacy_id='reading-unit:unit-paper' begin select raise(abort,'injected startup failure');end;",
    "drop trigger fail_startup_test;",
    "update structured_resources set content_json='{}' where id=?1",
    "select body from structured_reading_units where id='unit-paper'",
    "insert into agent_conversations(id,title) values(?1,'startup fixture')",
    "insert into agent_context_configurations(conversation_id,revision,state_json,updated_at) values(?1,1,?2,'now')",
    "insert into research_projects(id,title,summary,created_at) values('startup-project','Synthetic','','now');",
    "insert into manuscripts(id,project_id,title,created_at,updated_at) values(?1,'startup-project','Retained manuscript','now','now')",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'main.tex','tex',0,?2,'now')"
  ],
  "templates": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('populated-paper','journalArticle','Populated','now','now')",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('other-paper','journalArticle','Other','now','now')",
    "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'paper.pdf','application/pdf',1,'now')",
    "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('attachment','paper',?1,'paper.pdf','now')",
    "insert into source_anchors(id,item_id,attachment_id,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,created_at) values('anchor','paper','attachment',?1,0,'[]','A factual source sentence.','','','now')"
  ],
  "write-runtime": [
    "select count(*) from structured_resource_write_intents where request_id=?1",
    "select count(*) from structured_resource_operations where request_id=?1",
    "select count(*) from structured_resource_receipts where request_id=?1",
    "create trigger reject_runtime_receipt before insert on structured_resource_receipts when new.request_id='runtime-sql-failure' begin select raise(abort,'PRIVATE_DRIVER_MESSAGE');end;",
    "drop trigger reject_runtime_receipt"
  ],
  "review-runtime": [
    "create temp trigger reject_history_receipt before insert on structured_resource_receipts begin select raise(abort,'PRIVATE_DRIVER_MESSAGE'); end;",
    "drop trigger reject_history_receipt"
  ],
  "review-fixture": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('review-paper','journalArticle','Synthetic','now','now')",
    "select protected_fields_json from structured_resources where id=?1",
    "select count(*) from structured_resource_revisions where resource_id=?1",
    "select count(*) from structured_resource_receipts where resource_id=?1",
    "select count(*) from structured_resource_field_sources where resource_id=?1"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const result: string | undefined = resources[source][index]; if (result === undefined) throw new Error('missing original SQL identity'); return result;}
