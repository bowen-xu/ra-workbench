// Exact synthetic SQL literal values from original resource_tools/tests/frozen.rs.
export const SQL=[
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'frozen.pdf','application/pdf',1,'now')",
  "insert into attachments(id,item_id,content_sha256,display_name,created_at) values('frozen-pdf','paper',?1,'Frozen.pdf','now')",
  "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,scope_hash,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('frozen-run','paper_overview','generating','fixture-generation','fixture-v1','v1','v1',1,?1,1000,1000,5000,'now','now')",
  "insert into ai_evidence_bundles(id,run_id,scope_hash,retrieval_config_version,validation_status,created_at) values('frozen-bundle','frozen-run',?1,'v1','valid','now')",
  "insert into source_anchors(id,item_id,attachment_id,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,created_at) values(?1,'paper','frozen-pdf',?2,?3,'[]',?4,'','','now')",
  "insert into ai_evidence_items(id,bundle_id,citation_key,ordinal,anchor_id,paper_id,paper_title,attachment_id,content_sha256,page_index,quote_exact,context_text,relation_kind,validation_status,created_at) values(?1,'frozen-bundle',?2,?3,?1,'paper','Frozen','frozen-pdf',?4,?5,?6,?6,'context','valid','now')",
  "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values('frozen-parse','paper','frozen-pdf',?1,'fixture','success','success','{}','{}','now','now')",
  "insert into ai_docling_evidence_context_items(evidence_item_id,context_item_id,parse_run_id,raw_ref,item_kind,regions_json,created_at) values('frozen-2','P1-T3','frozen-parse','#/texts/2','text',?1,'now')",
  "select source_snapshot_id from structured_resource_revisions where resource_id=?1 order by revision desc limit 1"
] as const;
