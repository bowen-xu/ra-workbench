-- Migration 246: allow registered/plugin-declared AI task kinds and stage
-- kinds in Core's AI ledger (`ai_runs` and `ai_run_stages`).
-- Active status and kind values follow the declared-kind identifier shape
-- (`[A-Za-z][A-Za-z0-9_.:-]{0,63}`) established by migration 245, and
-- `user_goal` applies the bounded UTF-8 byte ceiling uniformly across kinds.
-- Foreign keys are disabled only for the rebuild and checked before commit.
create temporary table ai_runs_0246 as
select id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version, output_schema_version,
       user_goal, scope_hash, input_item_count, max_input_tokens, max_output_tokens, timeout_ms,
       cloud_consent_version, cloud_consented_at, cancel_requested, input_tokens, output_tokens,
       cache_hit_tokens, cache_miss_tokens, error_code, error_message, created_at, started_at, finished_at,
       updated_at, reasoning_effort, context_snapshot_id
from ai_runs;
drop table ai_runs;
create table "ai_runs" (
    id text primary key,
    task_kind text not null check (
        length(task_kind) between 1 and 64
        and task_kind glob '[A-Za-z]*'
        and task_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    status text not null check (
        length(status) between 1 and 64
        and status glob '[A-Za-z]*'
        and status not glob '*[^A-Za-z0-9_.:-]*'
    ),
    provider_id text not null references ai_provider_settings(provider_id) on delete restrict,
    model_id text not null,
    pipeline_version text not null,
    prompt_version text not null,
    output_schema_version integer not null check(output_schema_version >= 1),
    user_goal text not null default '' check(length(cast(user_goal as blob)) <= 64000),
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
from ai_runs_0246;
drop table ai_runs_0246;
create index ai_runs_status_created_idx on ai_runs(status, created_at desc);
create index ai_runs_provider_created_idx on ai_runs(provider_id, created_at desc);

create temporary table ai_run_stages_0246 as
select id, run_id, stage_kind, attempt, status, input_hash, output_hash, input_tokens,
       output_tokens, duration_ms, error_code, error_message, started_at, finished_at, created_at
from ai_run_stages;
drop table ai_run_stages;
create table "ai_run_stages" (
    id text primary key,
    run_id text not null references ai_runs(id) on delete cascade,
    stage_kind text not null check (
        length(stage_kind) between 1 and 64
        and stage_kind glob '[A-Za-z]*'
        and stage_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    attempt integer not null check(attempt >= 1),
    status text not null check(status in (
        'queued', 'running', 'succeeded', 'failed', 'canceled', 'discarded'
    )),
    input_hash text check(input_hash is null or length(input_hash) = 64),
    output_hash text check(output_hash is null or length(output_hash) = 64),
    input_tokens integer check(input_tokens is null or input_tokens >= 0),
    output_tokens integer check(output_tokens is null or output_tokens >= 0),
    duration_ms integer check(duration_ms is null or duration_ms >= 0),
    error_code text,
    error_message text,
    started_at text,
    finished_at text,
    created_at text not null,
    unique(run_id, stage_kind, attempt)
);
insert into ai_run_stages(id, run_id, stage_kind, attempt, status, input_hash, output_hash, input_tokens,
       output_tokens, duration_ms, error_code, error_message, started_at, finished_at, created_at)
select id, run_id, stage_kind, attempt, status, input_hash, output_hash, input_tokens,
       output_tokens, duration_ms, error_code, error_message, started_at, finished_at, created_at
from ai_run_stages_0246;
drop table ai_run_stages_0246;
create index ai_run_stages_run_idx on ai_run_stages(run_id, created_at, attempt);
