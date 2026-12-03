-- Core's run, evidence, recovery-audit, browser-capture and parse-run records
-- refer to a library item, an attachment, a source anchor, a context snapshot
-- and an analysis workflow by identifier only. Those parents belong to the
-- literature plugin, so Core no longer enforces the reference in its schema.
-- The owners settle their rows with their own statements: the trash cleanup
-- deletes the rows kept for an item and detaches the capture rows; removing an
-- attachment or taking back a failed import keeps what is still referred to and
-- otherwise removes the parse runs and detaches the capture rows; a note's
-- anchor that saved evidence still cites stays. Core's own references (provider
-- settings, candidates, runs, bundles, capture sessions and content objects)
-- stay. Column names, rows, indexes and triggers are otherwise unchanged.
-- Foreign keys are disabled only for the rebuild and checked by the migration
-- runner before commit.
create temporary table ai_runs_0241 as
select id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version, output_schema_version,
       user_goal, scope_hash, input_item_count, max_input_tokens, max_output_tokens, timeout_ms,
       cloud_consent_version, cloud_consented_at, cancel_requested, input_tokens, output_tokens,
       cache_hit_tokens, cache_miss_tokens, error_code, error_message, created_at, started_at, finished_at,
       updated_at, reasoning_effort, context_snapshot_id
from ai_runs;
drop table ai_runs;
create table "ai_runs" (
    id text primary key,
    task_kind text not null check(task_kind in (
        'provider_diagnostic', 'selection_explanation', 'paper_overview',
        'paper_profile_classification', 'paper_concept_map', 'paper_suggestions', 'reference_extraction', 'matrix_synthesis'
    )),
    status text not null check(status in (
        'draft', 'queued', 'resolving_scope', 'retrieving', 'extracting_evidence',
        'generating', 'validating', 'needs_review', 'partial', 'failed', 'canceled'
    )),
    provider_id text not null references ai_provider_settings(provider_id) on delete restrict,
    model_id text not null,
    pipeline_version text not null,
    prompt_version text not null,
    output_schema_version integer not null check(output_schema_version >= 1),
    user_goal text not null default '' check(
        (task_kind = 'paper_profile_classification' and length(cast(user_goal as blob)) <= 64000)
        or (task_kind <> 'paper_profile_classification' and length(user_goal) <= 2000)
    ),
    scope_hash text not null check(length(scope_hash) = 64),
    input_item_count integer not null default 0 check(input_item_count >= 0),
    max_input_tokens integer not null check(max_input_tokens between 1 and 1000000),
    max_output_tokens integer not null check(max_output_tokens between 1 and 100000),
    timeout_ms integer not null check(timeout_ms between 1000 and 300000),
    cloud_consent_version text,
    cloud_consented_at text,
    cancel_requested integer not null default 0 check(cancel_requested in (0, 1)),
    input_tokens integer check(input_tokens is null or input_tokens >= 0),
    output_tokens integer check(output_tokens is null or output_tokens >= 0),
    cache_hit_tokens integer check(cache_hit_tokens is null or cache_hit_tokens >= 0),
    cache_miss_tokens integer check(cache_miss_tokens is null or cache_miss_tokens >= 0),
    error_code text,
    error_message text,
    created_at text not null,
    started_at text,
    finished_at text,
    updated_at text not null,
    reasoning_effort text,
    context_snapshot_id text,
    check(
        (cloud_consent_version is null and cloud_consented_at is null)
        or (cloud_consent_version is not null and cloud_consented_at is not null)
    )
);
insert into ai_runs(id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version, output_schema_version,
       user_goal, scope_hash, input_item_count, max_input_tokens, max_output_tokens, timeout_ms,
       cloud_consent_version, cloud_consented_at, cancel_requested, input_tokens, output_tokens,
       cache_hit_tokens, cache_miss_tokens, error_code, error_message, created_at, started_at, finished_at,
       updated_at, reasoning_effort, context_snapshot_id)
select id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version, output_schema_version,
       user_goal, scope_hash, input_item_count, max_input_tokens, max_output_tokens, timeout_ms,
       cloud_consent_version, cloud_consented_at, cancel_requested, input_tokens, output_tokens,
       cache_hit_tokens, cache_miss_tokens, error_code, error_message, created_at, started_at, finished_at,
       updated_at, reasoning_effort, context_snapshot_id
from ai_runs_0241;
drop table ai_runs_0241;
create index ai_runs_status_created_idx on ai_runs(status, created_at desc);
create index ai_runs_provider_created_idx on ai_runs(provider_id, created_at desc);
create temporary table ai_evidence_items_0241 as
select id, bundle_id, citation_key, ordinal, anchor_id, paper_id, paper_title, attachment_id,
       content_sha256, page_index, page_label, quote_exact, quote_prefix, quote_suffix, context_text,
       relation_kind, validation_status, created_at
from ai_evidence_items;
drop table ai_evidence_items;
create table "ai_evidence_items" (
    id text primary key,
    bundle_id text not null references "ai_evidence_bundles"(id) on delete restrict,
    citation_key text not null check(length(citation_key) between 1 and 80),
    ordinal integer not null check(ordinal >= 0),
    anchor_id text not null,
    paper_id text not null,
    paper_title text not null,
    attachment_id text not null,
    content_sha256 text not null check(length(content_sha256) = 64),
    page_index integer not null check(page_index >= 0),
    page_label text,
    quote_exact text not null check(length(trim(quote_exact)) > 0),
    quote_prefix text not null default '',
    quote_suffix text not null default '',
    context_text text not null,
    relation_kind text not null check(relation_kind in ('direct_quote', 'context')),
    validation_status text not null check(validation_status in ('valid', 'invalid')),
    created_at text not null,
    unique(bundle_id, citation_key),
    unique(bundle_id, ordinal)
);
insert into ai_evidence_items(id, bundle_id, citation_key, ordinal, anchor_id, paper_id, paper_title, attachment_id,
       content_sha256, page_index, page_label, quote_exact, quote_prefix, quote_suffix, context_text,
       relation_kind, validation_status, created_at)
select id, bundle_id, citation_key, ordinal, anchor_id, paper_id, paper_title, attachment_id,
       content_sha256, page_index, page_label, quote_exact, quote_prefix, quote_suffix, context_text,
       relation_kind, validation_status, created_at
from ai_evidence_items_0241;
drop table ai_evidence_items_0241;
create index ai_evidence_items_anchor_idx on ai_evidence_items(anchor_id);
create temporary table ai_candidate_recovery_audits_0241 as
select id, candidate_id, run_id, workflow_id, recovery_kind, recovery_reason, recovery_version,
       original_run_status, original_run_error_code, original_run_error_message, original_attempt_status,
       original_attempt_error_code, original_attempt_error_message, recovered_at
from ai_candidate_recovery_audits;
drop table ai_candidate_recovery_audits;
create table ai_candidate_recovery_audits (
    id text primary key,
    candidate_id text not null unique references ai_candidates(id) on delete restrict,
    run_id text not null references ai_runs(id) on delete restrict,
    workflow_id text,
    recovery_kind text not null check(recovery_kind in (
        'run_only', 'paper_overview', 'paper_concept_map'
    )),
    recovery_reason text not null,
    recovery_version integer not null check(recovery_version >= 1),
    original_run_status text not null,
    original_run_error_code text,
    original_run_error_message text,
    original_attempt_status text,
    original_attempt_error_code text,
    original_attempt_error_message text,
    recovered_at text not null
);
insert into ai_candidate_recovery_audits(id, candidate_id, run_id, workflow_id, recovery_kind, recovery_reason, recovery_version,
       original_run_status, original_run_error_code, original_run_error_message, original_attempt_status,
       original_attempt_error_code, original_attempt_error_message, recovered_at)
select id, candidate_id, run_id, workflow_id, recovery_kind, recovery_reason, recovery_version,
       original_run_status, original_run_error_code, original_run_error_message, original_attempt_status,
       original_attempt_error_code, original_attempt_error_message, recovered_at
from ai_candidate_recovery_audits_0241;
drop table ai_candidate_recovery_audits_0241;
create index ai_candidate_recovery_audits_run_idx
    on ai_candidate_recovery_audits(run_id, recovered_at);
create temporary table browser_capture_items_0241 as
select scope, session_id, external_id, item_id, original_item_type, raw_json
from browser_capture_items;
drop table browser_capture_items;
create table browser_capture_items (
    scope text not null,
    session_id text not null,
    external_id text not null,
    item_id text,
    original_item_type text not null,
    raw_json text not null check(json_valid(raw_json)),
    primary key (scope, session_id, external_id),
    foreign key (scope, session_id)
        references browser_capture_sessions(scope, session_id) on delete cascade
);
insert into browser_capture_items(scope, session_id, external_id, item_id, original_item_type, raw_json)
select scope, session_id, external_id, item_id, original_item_type, raw_json
from browser_capture_items_0241;
drop table browser_capture_items_0241;
create index browser_capture_items_item_idx on browser_capture_items(item_id);
create temporary table browser_capture_attachments_0241 as
select scope, session_id, external_id, item_id, attachment_id, request_sha256, metadata_json,
       content_sha256, receipt_json, created_at
from browser_capture_attachments;
drop table browser_capture_attachments;
create table browser_capture_attachments (
    scope text not null,
    session_id text not null,
    external_id text not null,
    item_id text,
    attachment_id text,
    request_sha256 text not null check(length(request_sha256) = 64),
    metadata_json text not null check(json_valid(metadata_json)),
    content_sha256 text not null check(length(content_sha256) = 64),
    receipt_json text not null check(json_valid(receipt_json)),
    created_at text not null,
    primary key (scope, session_id, external_id),
    foreign key (scope, session_id)
        references browser_capture_sessions(scope, session_id) on delete cascade
);
insert into browser_capture_attachments(scope, session_id, external_id, item_id, attachment_id, request_sha256, metadata_json,
       content_sha256, receipt_json, created_at)
select scope, session_id, external_id, item_id, attachment_id, request_sha256, metadata_json,
       content_sha256, receipt_json, created_at
from browser_capture_attachments_0241;
drop table browser_capture_attachments_0241;
create index browser_capture_attachments_item_idx on browser_capture_attachments(item_id);
create index browser_capture_attachments_attachment_idx
    on browser_capture_attachments(attachment_id);
create temporary table docling_parse_runs_0241 as
select id, item_id, attachment_id, content_sha256, service_base_url, docling_status, parse_status,
       json_content, raw_response, error_message, processing_time_seconds, created_at, finished_at
from docling_parse_runs;
drop table docling_parse_runs;
create table docling_parse_runs (
    id text primary key,
    item_id text not null,
    attachment_id text not null,
    content_sha256 text not null references content_objects(sha256) on delete restrict,
    service_base_url text not null,
    docling_status text not null,
    parse_status text not null check(parse_status in ('running', 'success', 'partial_success', 'failure')),
    json_content text check(json_content is null or json_valid(json_content)),
    raw_response text not null check(json_valid(raw_response)),
    error_message text,
    processing_time_seconds real,
    created_at text not null,
    finished_at text not null
);
insert into docling_parse_runs(id, item_id, attachment_id, content_sha256, service_base_url, docling_status, parse_status,
       json_content, raw_response, error_message, processing_time_seconds, created_at, finished_at)
select id, item_id, attachment_id, content_sha256, service_base_url, docling_status, parse_status,
       json_content, raw_response, error_message, processing_time_seconds, created_at, finished_at
from docling_parse_runs_0241;
drop table docling_parse_runs_0241;
create index docling_parse_runs_attachment_created_idx
    on docling_parse_runs(attachment_id, created_at desc);
create index docling_parse_runs_item_created_idx
    on docling_parse_runs(item_id, created_at desc);
CREATE TRIGGER content_object_gc_docling_parse_run_insert
after insert on docling_parse_runs
begin
    delete from content_object_gc_candidates where content_sha256 = new.content_sha256;
end;
CREATE TRIGGER content_object_gc_docling_parse_run_delete
after delete on docling_parse_runs
when not exists (
    select 1 from content_object_references where content_sha256 = old.content_sha256
)
begin
    insert into content_object_gc_candidates (
        content_sha256, unreferenced_since, not_before, reason
    ) values (
        old.content_sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
        'live_reference_removed'
    ) on conflict(content_sha256) do nothing;
end;