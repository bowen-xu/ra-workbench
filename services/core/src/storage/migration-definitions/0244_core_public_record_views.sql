-- Migration 244: publish the remaining Core-owned read-only views that a
-- plugin needs to read Core records it does not own (ADR 0017 §4.2): the note
-- records and the AI run records a whole-library export lists beside the
-- plugin's own tables. Plugin SQL statements read these views instead of the
-- Core base tables.
--
-- The two note views of migration 243 gain the schema version column at the
-- end; a statement that names the earlier columns keeps working. The AI run
-- views are transitional: their tables move to the plugin that owns the AI
-- workflows, and the views are then removed.

drop view core_note_pages_v1;
create view core_note_pages_v1 as
select id, title, parent_page_id, position, status, is_favorite, revision,
       created_at, updated_at, trashed_at, document_title, schema_version
from note_pages;

drop view core_note_blocks_v1;
create view core_note_blocks_v1 as
select id, scope_kind, page_id, parent_block_id, position, block_type,
       props_json, content_json, plain_text, revision, status, is_favorite,
       created_at, updated_at, trashed_at, schema_version
from note_blocks;

create view core_note_links_v1 as
select id, source_page_id, source_block_id, target_kind, target_id, relation_type,
       target_snapshot_json, created_at
from note_links;

create view core_note_page_tags_v1 as
select page_id, tag_id
from note_page_tags;

create view core_project_note_pages_v1 as
select project_id, page_id, added_at
from project_note_pages;

-- The Core object of this name is itself a view (migration 143). SQLite names
-- the innermost view when it authorizes a read, so the public view selects the
-- same rows from the base tables under its own name.
create view core_project_reading_notes_v1 as
select sources.block_id, pages.project_id, pages.added_at
from reading_note_sources as sources
join project_note_pages as pages on pages.page_id = sources.page_id;

create view core_note_revisions_v1 as
select id, page_id, page_revision, schema_version, document_json, reason,
       created_at, is_pinned
from note_revisions;

create view core_note_block_assets_v1 as
select block_id, content_sha256, display_name, mime_type, created_at
from note_block_assets;

create view core_note_revision_assets_v1 as
select revision_id, content_sha256
from note_revision_assets;

create view core_reading_note_tags_v1 as
select sources.block_id, tags.tag_id
from reading_note_sources as sources
join note_page_tags as tags on tags.page_id = sources.page_id;

create view core_ai_runs_v1 as
select id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version,
       output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,
       max_output_tokens, timeout_ms, cloud_consent_version, cloud_consented_at,
       cancel_requested, input_tokens, output_tokens, cache_hit_tokens, cache_miss_tokens,
       error_code, error_message, created_at, started_at, finished_at, updated_at
from ai_runs;

create view core_ai_scope_items_v1 as
select id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
       object_revision, snapshot_hash, created_at
from ai_scope_items;

create view core_ai_run_stages_v1 as
select id, run_id, stage_kind, attempt, status, input_hash, output_hash, input_tokens,
       output_tokens, duration_ms, error_code, error_message, started_at, finished_at, created_at
from ai_run_stages;

create view core_ai_evidence_bundles_v1 as
select id, run_id, scope_hash, retrieval_config_version, validation_status, created_at
from ai_evidence_bundles;

create view core_ai_candidates_v1 as
select id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision,
       review_state, validation_status, original_payload_hash, created_at, updated_at
from ai_candidates;

create view core_ai_candidate_revisions_v1 as
select id, candidate_id, revision, payload_json, payload_hash, editor_kind, source_run_id,
       parent_revision, change_reason, created_at
from ai_candidate_revisions;

create view core_ai_candidate_summary_versions_v1 as
select id, candidate_id, candidate_revision, version, summary_text, source_kind,
       is_selected, idempotency_key, created_at, discarded_at
from ai_candidate_summary_versions;
