// Exact SQL literals extracted from fixed original structured_resources production only; test-only blocks excluded. Core remains the only executor.
export const SQL: Readonly<Record<string, readonly string[]>> = {
  "commands.rs": [
    "select creator_conversation_id from structured_resource_drafts where resource_id=?1 order by updated_at desc,id desc limit 1"
  ],
  "drafts.rs": [
    "select source_snapshot_id from structured_resource_drafts where id=?1 and revision=?2",
    "update structured_resource_drafts set errors_json=?3 where id=?1 and revision=?2",
    "select protected_fields_json from structured_resources where id=?1",
    "select source_snapshot_id from structured_resource_drafts where id=?1",
    "update structured_resources set title=?2 where id=?1",
    "delete from structured_resource_drafts where id=?1 and revision=?2",
    "select resource_id,revision,content_hash,request_hash from structured_resource_receipts where request_id=?1",
    "insert into structured_resource_receipts(request_id,resource_id,revision,content_hash,operation,request_hash,conversation_id,submission_id) values(?1,?2,?3,?4,?5,?6,?7,?8)",
    "select v.content_json from structured_resource_receipts r join structured_resource_revisions v on v.resource_id=r.resource_id and v.revision=r.revision where r.conversation_id=?1 and r.submission_id=?2 and r.resource_id=?3 and r.operation='write' order by r.revision desc limit 1",
    "select request_hash,result_json from structured_resource_operations where request_id=?1",
    "insert into structured_resource_operations(request_id,resource_id,request_hash,result_json,conversation_id,submission_id) values(?1,?2,?3,?4,?5,?6)",
    "select result_json from structured_resource_operations where request_id=?1"
  ],
  "drafts/recovery.rs": [
    "update structured_resource_drafts set errors_json=?3 where id=?1 and revision=?2"
  ],
  "hbs.rs": [
    "select exists(select 1 from structured_resource_drafts where resource_id=?1)",
    "select protected_fields_json from structured_resources where id=?1",
    "update structured_resources set title=?2 where id=?1"
  ],
  "history.rs": [
    "select protected_fields_json from structured_resource_revisions where resource_id=?1 and revision=?2",
    "select exists(select 1 from structured_resource_receipts r join structured_resource_revisions v on v.resource_id=r.resource_id and v.revision=r.revision where r.resource_id=?1 and r.revision=?2 and r.operation in ('write','review') and v.editor_kind in ('human','review'))",
    "select source_snapshot_id from structured_resource_revisions where resource_id=?1 and revision=?2",
    "delete from structured_resource_field_sources where resource_id=?1 and revision=?2",
    "insert into structured_resource_field_sources(resource_id,revision,field_id,source_snapshot_id) select resource_id,?3,field_id,source_snapshot_id from structured_resource_field_sources where resource_id=?1 and revision=?2",
    "update structured_resource_revisions set source_snapshot_id=?3 where resource_id=?1 and revision=?2"
  ],
  "legacy.rs": [
    "select exists(select 1 from structured_resource_legacy_imports where import_key=?1)",
    "insert into structured_resource_legacy_imports(import_key) values(?1) on conflict(import_key) do nothing",
    "select resource_id from structured_resource_legacy_versions where legacy_id=?1 and legacy_revision=1",
    "select resource_id from structured_resource_legacy_versions where legacy_id=?1 and legacy_revision=1",
    "insert into structured_resource_legacy_versions(legacy_id,legacy_revision,resource_id,payload_json) values(?1,1,?2,?3)",
    "insert into structured_resources(id,kind,title) values(?1,'readingTemplate',?2)",
    "insert into structured_resource_legacy_versions(legacy_id,legacy_revision,resource_id,payload_json) values(?1,1,?2,?3)",
    "select c.id,c.current_revision,c.candidate_kind,r.payload_json,c.review_state,c.evidence_bundle_id from ai_candidates c join ai_candidate_revisions r on r.candidate_id=c.id and r.revision=c.current_revision where c.candidate_kind in ('paper_portrait_v1','paper_overview_unit_v1') and exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id=?1) and not exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id!=?1) order by c.created_at desc,c.id desc",
    "insert into structured_resource_legacy_versions(legacy_id,legacy_revision,resource_id,payload_json) select candidate_id,revision,?2,payload_json from ai_candidate_revisions where candidate_id=?1 on conflict(legacy_id,legacy_revision) do nothing",
    "select d.candidate_id from ai_review_decisions d join ai_candidates c on c.id=d.candidate_id where c.candidate_kind='paper_portrait_v1' and d.action in ('accept_unchanged','accept_after_edit') and exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id=?1) order by d.created_at desc,d.id desc limit 1",
    "select u.id,u.body,u.unit_kind,u.revision,f.field_id from structured_reading_units u left join reading_unit_template_fields f on f.reading_unit_id=u.id where u.paper_id=?1 and u.reverted_at is null order by u.updated_at,u.id",
    "insert into structured_resource_legacy_versions(legacy_id,legacy_revision,resource_id,payload_json) values(?1,?2,?3,?4) on conflict(legacy_id,legacy_revision) do nothing",
    "select s.id,s.quote_exact from reading_unit_evidence_links l join source_anchors s on s.id=l.anchor_id where l.reading_unit_id=?1 order by l.created_at,l.id",
    "select exists(select 1 from ai_overview_field_confirmations f left join ai_overview_confirmation_undos u on u.batch_id=f.batch_id left join ai_overview_field_review_resets r on r.field_confirmation_id=f.id where f.target_reading_unit_id=?1 and f.target_applied_revision=?2 and u.id is null and r.id is null)"
  ],
  "legacy/template_import.rs": [
    "select profile_refs_json from paper_reading_profile_selections where paper_id=?1",
    "select exists(select 1 from structured_reading_units where paper_id=?1 and reverted_at is null)",
    "insert into structured_resource_legacy_versions(legacy_id,legacy_revision,resource_id,payload_json) values(?1,1,?2,?3) on conflict(legacy_id,legacy_revision) do nothing",
    "insert into structured_resource_drafts(id,resource_id,creator_scope,base_revision,revision,content,content_hash,source_snapshot_id) values(?1,?2,'human',0,1,?3,?4,?5) on conflict(resource_id,creator_scope) do nothing"
  ],
  "legacy_guard.rs": [
    "select exists(select 1 from paper_reading_profile_selections where paper_id=?1 and json_array_length(profile_refs_json)>0) or exists(select 1 from structured_reading_units where paper_id=?1 and reverted_at is null) or exists(select 1 from ai_candidates c where c.candidate_kind in ('paper_portrait_v1','paper_overview_unit_v1') and exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id=?1) and not exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id!=?1))",
    "select exists(select 1 from structured_resources r left join structured_paper_template_owners o on o.template_id=r.id where coalesce(r.paper_id,o.paper_id)=?1 and r.revision>0)"
  ],
  "legacy_profiles.rs": [
    "select id,version,profile_kind,label,description,field_kinds_json from reading_profiles where review_status='approved' order by id,version",
    "select exists(select 1 from structured_resource_legacy_versions where legacy_id=?1 and legacy_revision=?2)",
    "select resource_id from structured_resource_legacy_versions where legacy_id=?1 order by legacy_revision desc limit 1",
    "insert into structured_resources(id,kind,title) values(?1,'readingTemplate',?2) on conflict(id) do nothing",
    "update structured_resources set title=?2 where id=?1",
    "insert into structured_resource_legacy_versions(legacy_id,legacy_revision,resource_id,payload_json) values(?1,?2,?3,?4)",
    "select payload_json from structured_resource_legacy_versions where legacy_id=?1 and legacy_revision=?2"
  ],
  "provenance.rs": [
    "select source_snapshot_id from structured_resource_field_sources where resource_id=?1 and revision=?2 and field_id=?3 order by source_snapshot_id",
    "delete from structured_resource_field_sources where resource_id=?1 and revision=?2 and field_id=?3",
    "insert into structured_resource_field_sources(resource_id,revision,field_id,source_snapshot_id) values(?1,?2,?3,?4)",
    "select revision,content_json,source_snapshot_id from structured_resource_revisions where resource_id=?1 and revision<?2 order by revision desc",
    "select revision,content_json,source_snapshot_id from structured_resource_revisions where resource_id=?1 order by revision desc"
  ],
  "repository.rs": [
    "select exists(select 1 from bibliographic_items where id=?1 and trashed_at is null)",
    "insert into structured_resources(id,kind,paper_id,title) values(?1,?2,?3,?4) on conflict(paper_id,kind) do nothing",
    "select r.id from structured_resources r left join structured_paper_template_owners o on o.template_id=r.id where coalesce(r.paper_id,o.paper_id)=?1 and r.kind=?2",
    "select r.id from structured_resources r left join structured_paper_template_owners o on o.template_id=r.id left join bibliographic_items p on p.id=coalesce(r.paper_id,o.paper_id) where (?1 is null or coalesce(r.paper_id,o.paper_id)=?1) and (coalesce(r.paper_id,o.paper_id) is null or p.trashed_at is null) order by r.created_at,r.id",
    "select r.id,r.kind,coalesce(r.paper_id,o.paper_id),r.title,r.revision from structured_resources r left join structured_paper_template_owners o on o.template_id=r.id left join bibliographic_items p on p.id=coalesce(r.paper_id,o.paper_id) where r.id=?1 and (coalesce(r.paper_id,o.paper_id) is null or p.trashed_at is null)",
    "select exists(select 1 from structured_resource_drafts where resource_id=?1 and creator_conversation_id=?2) or exists(select 1 from structured_resource_creations where resource_id=?1 and creator_conversation_id=?2)",
    "select content_json,baseline_json,reviewed_fields_json,template_id,template_revision from structured_resource_revisions where resource_id=?1 and revision=?2",
    "select r.id from structured_resources r left join structured_paper_template_owners o on o.template_id=r.id left join bibliographic_items p on p.id=coalesce(r.paper_id,o.paper_id) where (?1 is null or coalesce(r.paper_id,o.paper_id)=?1) and (coalesce(r.paper_id,o.paper_id) is null or p.trashed_at is null) order by r.created_at,r.id",
    "select r.id,r.kind,coalesce(r.paper_id,o.paper_id),r.title,r.revision,r.content_json,r.baseline_json,r.reviewed_fields_json,r.template_id,r.template_revision from structured_resources r left join structured_paper_template_owners o on o.template_id=r.id left join bibliographic_items p on p.id=coalesce(r.paper_id,o.paper_id) where r.id=?1 and (coalesce(r.paper_id,o.paper_id) is null or p.trashed_at is null)",
    "select id,resource_id,base_revision,revision,content,content_hash,creator_conversation_id,errors_json from structured_resource_drafts where resource_id=?1 and creator_scope=?2",
    "select source_snapshot_id from structured_resource_revisions where resource_id=?1 and source_snapshot_id is not null order by revision desc limit 1",
    "update structured_resources set revision=?2,content_json=?3,baseline_json=?4,reviewed_fields_json=?5,protected_fields_json=?6,template_id=?7,template_revision=?8,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1",
    "insert into structured_resource_revisions(resource_id,revision,content_json,baseline_json,reviewed_fields_json,protected_fields_json,editor_kind,source_snapshot_id,template_id,template_revision) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"
  ],
  "review.rs": [
    "select protected_fields_json from structured_resources where id=?1",
    "update structured_resources set title=?2 where id=?1",
    "select source_snapshot_id from structured_resource_revisions where resource_id=?1 and content_json is ?2 order by revision desc limit 1",
    "select revision from structured_resource_revisions where resource_id=?1 order by revision desc",
    "select content_json,reviewed_fields_json from structured_resource_revisions where resource_id=?1 order by revision desc"
  ],
  "startup.rs": [
    "select id from bibliographic_items where trashed_at is null order by id",
    "select revision from agent_context_configurations where conversation_id=?1",
    "select exists(select 1 from agent_conversations where id=?1)",
    "select exists(select 1 from agent_context_configurations where conversation_id=?1)",
    "select count(*) from structured_resources r where r.kind='readingTemplate' and not exists(select 1 from structured_paper_template_owners o where o.template_id=r.id)"
  ],
  "templates.rs": [
    "select resource_id,creator_conversation_id from structured_resource_creations where request_id=?1",
    "insert into structured_resources(id,kind,title) values(?1,'readingTemplate',?2)",
    "insert into structured_resource_creations(request_id,resource_id,creator_conversation_id) values(?1,?2,?3)",
    "select protected_fields_json from structured_resources where id=?1",
    "update structured_resources set template_id=?2,template_revision=?3 where id=?1"
  ],
  "validation.rs": [
    "select content_json from structured_resource_revisions where resource_id=?1 and revision=?2"
  ],
  "write_ahead.rs": [
    "select request_hash,draft_id,draft_revision from structured_resource_write_intents where request_id=?1",
    "select source_snapshot_id from structured_resource_drafts where resource_id=?1 and creator_scope=?2",
    "insert into structured_resource_drafts(id,resource_id,creator_scope,creator_conversation_id,base_revision,revision,content,content_hash,source_snapshot_id,errors_json) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) on conflict(resource_id,creator_scope) do update set base_revision=excluded.base_revision,revision=excluded.revision,content=excluded.content,content_hash=excluded.content_hash,source_snapshot_id=excluded.source_snapshot_id,errors_json=excluded.errors_json,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    "insert into structured_resource_write_intents(request_id,resource_id,request_hash,draft_id,draft_revision,creator_scope) values(?1,?2,?3,?4,?5,?6)"
  ]
};
