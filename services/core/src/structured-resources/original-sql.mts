// Exact SQL literals retained for Agent text-tools structured read/write.
export const SQL: Readonly<Record<string, readonly string[]>> = {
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
  "legacy.rs": [
    "select exists(select 1 from structured_resource_legacy_imports where import_key=?1)",
    "insert into structured_resource_legacy_imports(import_key) values(?1) on conflict(import_key) do nothing"
  ],
  "legacy_guard.rs": [
    "select exists(select 1 from paper_reading_profile_selections where paper_id=?1 and json_array_length(profile_refs_json)>0) or exists(select 1 from structured_reading_units where paper_id=?1 and reverted_at is null) or exists(select 1 from ai_candidates c where c.candidate_kind in ('paper_portrait_v1','paper_overview_unit_v1') and exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id=?1) and not exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id!=?1))"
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
  "templates.rs": [
    "select resource_id,creator_conversation_id from structured_resource_creations where request_id=?1",
    "insert into structured_resources(id,kind,title) values(?1,'readingTemplate',?2)",
    "insert into structured_resource_creations(request_id,resource_id,creator_conversation_id) values(?1,?2,?3)"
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
