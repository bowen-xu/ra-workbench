-- Agent rows refer to a writing manuscript by identifier only. Core no longer
-- enforces the reference in the schema. The Agent owners keep the two former
-- rules in the caller's transaction: a record that is still referred to is not
-- deleted, and rows that exist only for a deleted record go with it. Column
-- names, rows, indexes and triggers are otherwise unchanged. Foreign keys are
-- disabled only for the rebuild and checked by the migration runner before
-- commit.
create temporary table agent_change_sets_0238 as
select id, conversation_id, request_id, turn_id, context_snapshot_id,
    manuscript_id, lease_id, manifest_hash, inventory_hash, schema_version,
    status, created_at, baseline_json from agent_change_sets;
drop table agent_change_sets;
create table agent_change_sets (
    id text primary key,
    conversation_id text not null,
    request_id text not null,
    turn_id text not null,
    context_snapshot_id text not null,
    manuscript_id text not null,
    lease_id text not null,
    manifest_hash text not null check(length(manifest_hash) = 64),
    inventory_hash text not null check(length(inventory_hash) = 64),
    schema_version integer not null check(schema_version = 1),
    status text not null default 'pending' check(status in
        ('pending','rejected','applying','applied','conflict','recovery_required','undone')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    baseline_json text not null default 'null' check(json_valid(baseline_json)),
    unique(conversation_id, request_id, lease_id, inventory_hash)
);
insert into agent_change_sets(id, conversation_id, request_id, turn_id, context_snapshot_id,
    manuscript_id, lease_id, manifest_hash, inventory_hash, schema_version, status, created_at, baseline_json)
select id, conversation_id, request_id, turn_id, context_snapshot_id, manuscript_id,
    lease_id, manifest_hash, inventory_hash, schema_version, status, created_at, baseline_json
from agent_change_sets_0238;
drop table agent_change_sets_0238;
create index agent_change_sets_history_idx
    on agent_change_sets(conversation_id, manuscript_id, created_at desc, id desc);
create trigger agent_change_sets_immutable
before update of id, conversation_id, request_id, turn_id, context_snapshot_id,
    manuscript_id, lease_id, manifest_hash, inventory_hash, schema_version, created_at
on agent_change_sets
begin select raise(abort, 'immutable change set'); end;
create trigger agent_change_set_baseline_immutable
before update of baseline_json on agent_change_sets
begin select raise(abort, 'immutable proposal baseline'); end;
create trigger agent_change_sets_submission_insert
before insert on agent_change_sets
when not exists(select 1 from agent_submissions s
    where s.conversation_id=new.conversation_id and s.request_id=new.request_id
      and s.turn_id=new.turn_id and s.context_snapshot_id=new.context_snapshot_id)
begin select raise(abort, 'missing proposal submission'); end;

create temporary table agent_git_workspaces_0238 as
select id, manuscript_id, repository_root, worktree_path, revision, state, created_at, released_at
from agent_git_workspaces;
drop table agent_git_workspaces;
create table agent_git_workspaces (
    id text primary key,
    manuscript_id text not null,
    repository_root text not null,
    worktree_path text not null unique,
    revision text not null,
    state text not null default 'active' check(state in ('active','released','recovery_required')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    released_at text
);
insert into agent_git_workspaces(id, manuscript_id, repository_root, worktree_path, revision, state, created_at, released_at)
select id, manuscript_id, repository_root, worktree_path, revision, state, created_at, released_at
from agent_git_workspaces_0238;
drop table agent_git_workspaces_0238;
create index agent_git_workspaces_manuscript_idx
    on agent_git_workspaces(manuscript_id, created_at desc, id desc);

create temporary table agent_manuscript_instruction_trust_0238 as
select manuscript_id, revision, granted, canonical_path, device, inode, updated_at
from agent_manuscript_instruction_trust;
drop table agent_manuscript_instruction_trust;
create table agent_manuscript_instruction_trust (
    manuscript_id text primary key,
    revision integer not null check (revision between 1 and 9007199254740991),
    granted integer not null check (granted in (0, 1)),
    canonical_path text not null,
    device text not null,
    inode text not null,
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
insert into agent_manuscript_instruction_trust(manuscript_id, revision, granted, canonical_path, device, inode, updated_at)
select manuscript_id, revision, granted, canonical_path, device, inode, updated_at
from agent_manuscript_instruction_trust_0238;
drop table agent_manuscript_instruction_trust_0238;
