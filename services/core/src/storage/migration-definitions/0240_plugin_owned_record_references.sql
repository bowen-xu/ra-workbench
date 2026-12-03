-- The Agent's paper records and project membership refer to a library item,
-- its context snapshot and its analysis workflow by identifier only. Those
-- parents belong to the literature plugin, so Core no longer enforces the
-- reference in its schema. The owners settle their rows with their own
-- statements: an item that an analysis binding or submission still refers to
-- is not taken back, and rows kept only for a deleted item go with it. Core's
-- own references (conversations, submissions, runs, candidates and projects)
-- stay. Column names, rows, indexes and triggers are otherwise unchanged.
-- Foreign keys are disabled only for the rebuild and checked by the migration
-- runner before commit.
create temporary table agent_paper_analysis_bindings_0240 as
select workflow_id, conversation_id, paper_id, context_snapshot_id, created_at
from agent_paper_analysis_bindings;
drop table agent_paper_analysis_bindings;
create table agent_paper_analysis_bindings (
    workflow_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    paper_id text not null,
    context_snapshot_id text not null,
    created_at text not null
);
insert into agent_paper_analysis_bindings(workflow_id, conversation_id, paper_id, context_snapshot_id, created_at)
select workflow_id, conversation_id, paper_id, context_snapshot_id, created_at
from agent_paper_analysis_bindings_0240;
drop table agent_paper_analysis_bindings_0240;
create index agent_paper_analysis_bindings_paper_idx
    on agent_paper_analysis_bindings(paper_id, created_at desc);
create index agent_paper_analysis_bindings_conversation_idx
    on agent_paper_analysis_bindings(conversation_id);

create temporary table agent_paper_analysis_submissions_0240 as
select attempt_id, conversation_id, request_id, turn_id, context_snapshot_id,
    paper_id, created_at, ai_run_id, candidate_id, terminal_status, updated_at
from agent_paper_analysis_submissions;
drop table agent_paper_analysis_submissions;
create table agent_paper_analysis_submissions (
    attempt_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    request_id text not null,
    turn_id text not null,
    context_snapshot_id text not null,
    paper_id text not null,
    created_at text not null,
    ai_run_id text references ai_runs(id) on delete set null,
    candidate_id text references ai_candidates(id) on delete set null,
    terminal_status text,
    updated_at text,
    unique(conversation_id, request_id),
    unique(conversation_id, turn_id)
);
insert into agent_paper_analysis_submissions(attempt_id, conversation_id, request_id, turn_id, context_snapshot_id,
    paper_id, created_at, ai_run_id, candidate_id, terminal_status, updated_at)
select attempt_id, conversation_id, request_id, turn_id, context_snapshot_id,
    paper_id, created_at, ai_run_id, candidate_id, terminal_status, updated_at
from agent_paper_analysis_submissions_0240;
drop table agent_paper_analysis_submissions_0240;
create index agent_paper_analysis_submissions_conversation_idx
    on agent_paper_analysis_submissions(conversation_id, created_at desc);
create index agent_paper_analysis_submissions_terminal_idx
    on agent_paper_analysis_submissions(terminal_status, updated_at);

create temporary table agent_paper_reading_history_migrations_0240 as
select paper_id, legacy_session_id, conversation_id, expected_event_count, status,
    created_at, completed_at, event_intent_required
from agent_paper_reading_history_migrations;
drop table agent_paper_reading_history_migrations;
create table agent_paper_reading_history_migrations (
    paper_id text not null,
    legacy_session_id text not null,
    conversation_id text not null unique references agent_conversations(id) on delete cascade,
    expected_event_count integer not null check(expected_event_count >= 0),
    status text not null check(status in ('pending', 'complete')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    completed_at text,
    event_intent_required integer not null default 0 check(event_intent_required in (0, 1)),
    primary key(paper_id, legacy_session_id)
);
insert into agent_paper_reading_history_migrations(paper_id, legacy_session_id, conversation_id,
    expected_event_count, status, created_at, completed_at, event_intent_required)
select paper_id, legacy_session_id, conversation_id, expected_event_count, status,
    created_at, completed_at, event_intent_required
from agent_paper_reading_history_migrations_0240;
drop table agent_paper_reading_history_migrations_0240;
create index agent_paper_reading_history_migrations_paper_idx
    on agent_paper_reading_history_migrations(paper_id);
create trigger agent_legacy_import_guard_insert
after insert on agent_paper_reading_history_migrations
when new.status='pending'
begin
    insert into agent_legacy_import_recovery_guards(conversation_id) values(new.conversation_id)
    on conflict(conversation_id) do nothing;
end;
create trigger agent_legacy_import_guard_pending_update
after update of status, conversation_id on agent_paper_reading_history_migrations
when new.status='pending'
begin
    insert into agent_legacy_import_recovery_guards(conversation_id) values(new.conversation_id)
    on conflict(conversation_id) do nothing;
end;
create trigger agent_legacy_import_guard_complete
after update of status, conversation_id on agent_paper_reading_history_migrations
when old.status='pending' and new.status='complete' and old.conversation_id=new.conversation_id
begin
    delete from agent_legacy_import_recovery_guards where conversation_id=old.conversation_id;
end;

create temporary table agent_paper_reading_legacy_sessions_0240 as
select conversation_id, paper_id, legacy_session_id, attachment_ids_json,
    parse_run_ids_json, bootstrap_kind, source_workflow_id, source_workflow_revision,
    bootstrap_messages_json, bootstrap_hash, status, title, created_at, updated_at
from agent_paper_reading_legacy_sessions;
drop table agent_paper_reading_legacy_sessions;
create table agent_paper_reading_legacy_sessions (
    conversation_id text primary key references agent_conversations(id) on delete cascade,
    paper_id text not null,
    legacy_session_id text not null,
    attachment_ids_json text not null check(json_valid(attachment_ids_json) and json_type(attachment_ids_json) = 'array'),
    parse_run_ids_json text not null check(json_valid(parse_run_ids_json) and json_type(parse_run_ids_json) = 'array'),
    bootstrap_kind text not null check(bootstrap_kind in ('fresh_paper', 'structured_history')),
    source_workflow_id text,
    source_workflow_revision integer check(source_workflow_revision is null or source_workflow_revision >= 1),
    bootstrap_messages_json text not null check(json_valid(bootstrap_messages_json) and json_type(bootstrap_messages_json) = 'array'),
    bootstrap_hash text check(bootstrap_hash is null or length(bootstrap_hash) = 64),
    status text not null,
    title text not null,
    created_at text not null,
    updated_at text not null,
    unique(paper_id, legacy_session_id)
);
insert into agent_paper_reading_legacy_sessions(conversation_id, paper_id, legacy_session_id, attachment_ids_json,
    parse_run_ids_json, bootstrap_kind, source_workflow_id, source_workflow_revision,
    bootstrap_messages_json, bootstrap_hash, status, title, created_at, updated_at)
select conversation_id, paper_id, legacy_session_id, attachment_ids_json,
    parse_run_ids_json, bootstrap_kind, source_workflow_id, source_workflow_revision,
    bootstrap_messages_json, bootstrap_hash, status, title, created_at, updated_at
from agent_paper_reading_legacy_sessions_0240;
drop table agent_paper_reading_legacy_sessions_0240;
create index agent_paper_reading_legacy_sessions_paper_idx
    on agent_paper_reading_legacy_sessions(paper_id, updated_at desc);

create temporary table agent_paper_submission_scopes_0240 as
select conversation_id, request_id, turn_id, paper_id, paper_context_snapshot_id,
    context_hash, created_at
from agent_paper_submission_scopes;
drop table agent_paper_submission_scopes;
create table agent_paper_submission_scopes (
    conversation_id text not null,
    request_id text not null,
    turn_id text not null unique,
    paper_id text not null,
    paper_context_snapshot_id text not null,
    context_hash text not null check(length(context_hash) = 64),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    primary key(conversation_id, request_id),
    foreign key(conversation_id, request_id)
        references agent_submissions(conversation_id, request_id) on delete cascade
);
insert into agent_paper_submission_scopes(conversation_id, request_id, turn_id, paper_id,
    paper_context_snapshot_id, context_hash, created_at)
select conversation_id, request_id, turn_id, paper_id, paper_context_snapshot_id, context_hash, created_at
from agent_paper_submission_scopes_0240;
drop table agent_paper_submission_scopes_0240;
create index agent_paper_submission_scopes_paper_idx
    on agent_paper_submission_scopes(paper_id, conversation_id);

create temporary table project_items_0240 as
select project_id, item_id, added_at from project_items;
drop table project_items;
create table project_items (
    project_id text not null references research_projects(id) on delete cascade,
    item_id text not null,
    added_at text not null,
    primary key(project_id, item_id)
);
insert into project_items(project_id, item_id, added_at)
select project_id, item_id, added_at from project_items_0240;
drop table project_items_0240;
