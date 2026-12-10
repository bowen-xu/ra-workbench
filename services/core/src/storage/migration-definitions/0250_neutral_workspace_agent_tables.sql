-- Migration 250: neutralize Core's workspace-agent tables, column names,
-- indexes and triggers. Renames `agent_manuscript_instruction_trust` to
-- `agent_workspace_instruction_trust`, renames the five `writing_agent_*`
-- workspace delivery/generation tables to `agent_workspace_*` without foreign
-- keys to plugin-owned `manuscripts`, renames `manuscript_id` to `resource_id`
-- across Core's workspace-agent tables, removes the Core trigger crossing into
-- plugin-owned `writing_document_checkpoints`, and clears obsolete adoption and
-- crossing records for the reclaimed Core tables.
-- Foreign keys are disabled only for the rebuild and checked before commit.

-- 1. agent_manuscript_instruction_trust -> agent_workspace_instruction_trust
create table agent_workspace_instruction_trust (
    resource_id text primary key,
    revision integer not null check (revision between 1 and 9007199254740991),
    granted integer not null check (granted in (0, 1)),
    canonical_path text not null,
    device text not null,
    inode text not null,
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
insert into agent_workspace_instruction_trust(resource_id, revision, granted, canonical_path, device, inode, updated_at)
select manuscript_id, revision, granted, canonical_path, device, inode, updated_at
from agent_manuscript_instruction_trust;
drop table agent_manuscript_instruction_trust;

-- 2. agent_git_workspaces (manuscript_id -> resource_id)
create temporary table agent_git_workspaces_0250 as
select id, manuscript_id, repository_root, worktree_path, revision, state, created_at, released_at
from agent_git_workspaces;
drop table agent_git_workspaces;
create table agent_git_workspaces (
    id text primary key,
    resource_id text not null,
    repository_root text not null,
    worktree_path text not null unique,
    revision text not null,
    state text not null default 'active' check(state in ('active','released','recovery_required')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    released_at text
);
insert into agent_git_workspaces(id, resource_id, repository_root, worktree_path, revision, state, created_at, released_at)
select id, manuscript_id, repository_root, worktree_path, revision, state, created_at, released_at
from agent_git_workspaces_0250;
drop table agent_git_workspaces_0250;
create index agent_git_workspaces_resource_idx
    on agent_git_workspaces(resource_id, created_at desc, id desc);

-- 3. agent_execution_workspaces (manuscript_id -> resource_id)
create temporary table agent_execution_workspaces_0250 as
select conversation_id, request_id, turn_id, context_snapshot_id, manuscript_id,
       lease_id, manifest_hash, manifest_json, policy, state
from agent_execution_workspaces;
drop table agent_execution_workspaces;
create table agent_execution_workspaces (
    conversation_id text not null,
    request_id text not null,
    turn_id text not null unique,
    context_snapshot_id text not null,
    resource_id text not null,
    lease_id text not null unique,
    manifest_hash text not null check (length(manifest_hash) = 64),
    manifest_json text not null check (json_valid(manifest_json)),
    policy text not null default 'offline_workspace_v1' check (policy = 'offline_workspace_v1'),
    state text not null default 'prepared' check (state in ('prepared', 'approved', 'revoked')),
    primary key (conversation_id, request_id),
    foreign key (conversation_id, request_id) references agent_submissions(conversation_id, request_id) on delete cascade
);
insert into agent_execution_workspaces(conversation_id, request_id, turn_id, context_snapshot_id, resource_id,
       lease_id, manifest_hash, manifest_json, policy, state)
select conversation_id, request_id, turn_id, context_snapshot_id, manuscript_id,
       lease_id, manifest_hash, manifest_json, policy, state
from agent_execution_workspaces_0250;
drop table agent_execution_workspaces_0250;

create trigger agent_workspace_discard_fences_authorization
before update of state on agent_execution_workspaces
when new.state != 'revoked' and exists(select 1 from agent_workspace_discards d
    where d.conversation_id = old.conversation_id and d.request_id = old.request_id)
begin
    select raise(abort, 'discarded workspace authority');
end;
create trigger agent_workspace_discard_fences_identity
before update of conversation_id, request_id, turn_id, context_snapshot_id, resource_id,
    lease_id, manifest_hash, manifest_json on agent_execution_workspaces
when exists(select 1 from agent_workspace_discards d
    where d.conversation_id = old.conversation_id and d.request_id = old.request_id)
begin
    select raise(abort, 'discarding workspace identity');
end;
create trigger agent_workspace_discard_fences_preparation
before insert on agent_execution_workspaces
when exists(select 1 from agent_workspace_discards d
    where (d.conversation_id = new.conversation_id and d.request_id = new.request_id)
       or d.lease_id = new.lease_id)
begin
    select raise(abort, 'discarded workspace');
end;
create trigger agent_workspace_discard_preserves_pending_binding
before delete on agent_execution_workspaces
when exists(select 1 from agent_workspace_discards d
    where d.conversation_id = old.conversation_id and d.request_id = old.request_id
      and d.state = 'pending')
  and not exists(select 1 from agent_force_delete_markers m
    where m.conversation_id=old.conversation_id)
begin
    select raise(abort, 'pending workspace discard');
end;

-- 4. agent_workspace_discards (manuscript_id -> resource_id)
create temporary table agent_workspace_discards_0250 as
select operation_id, conversation_id, request_id, turn_id, context_snapshot_id,
       manuscript_id, lease_id, environment_id, manifest_hash, inventory_hash,
       state, created_at, completed_at
from agent_workspace_discards;
drop table agent_workspace_discards;
create table agent_workspace_discards (
    operation_id text primary key,
    conversation_id text not null,
    request_id text not null,
    turn_id text not null,
    context_snapshot_id text not null,
    resource_id text not null,
    lease_id text not null unique,
    environment_id text not null,
    manifest_hash text not null check(length(manifest_hash) = 64),
    inventory_hash text not null check(length(inventory_hash) = 64),
    state text not null default 'pending' check(state in ('pending','complete')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    completed_at text,
    unique(conversation_id, request_id),
    check((state = 'pending' and completed_at is null) or
          (state = 'complete' and completed_at is not null))
);
insert into agent_workspace_discards(operation_id, conversation_id, request_id, turn_id, context_snapshot_id,
       resource_id, lease_id, environment_id, manifest_hash, inventory_hash, state, created_at, completed_at)
select operation_id, conversation_id, request_id, turn_id, context_snapshot_id,
       manuscript_id, lease_id, environment_id, manifest_hash, inventory_hash, state, created_at, completed_at
from agent_workspace_discards_0250;
drop table agent_workspace_discards_0250;

create trigger agent_workspace_discard_identity_immutable
before update of operation_id, conversation_id, request_id, turn_id, context_snapshot_id,
    resource_id, lease_id, environment_id, manifest_hash, inventory_hash, created_at
on agent_workspace_discards
begin
    select raise(abort, 'immutable workspace discard');
end;
create trigger agent_workspace_discard_retained
before delete on agent_workspace_discards
when not exists(select 1 from agent_force_delete_markers m
    where m.conversation_id=old.conversation_id)
begin
    select raise(abort, 'retained workspace discard');
end;
create trigger agent_workspace_discard_terminal
before update of state, completed_at on agent_workspace_discards
when old.state = 'complete' or new.state != 'complete'
begin
    select raise(abort, 'terminal workspace discard');
end;

-- 5. agent_deleted_workspace_gc (manuscript_id -> resource_id)
create temporary table agent_deleted_workspace_gc_0250 as
select operation_id, conversation_id, turn_id, manuscript_id, lease_id
from agent_deleted_workspace_gc;
drop table agent_deleted_workspace_gc;
create table agent_deleted_workspace_gc (
    operation_id text not null,
    conversation_id text not null,
    turn_id text not null,
    resource_id text not null,
    lease_id text not null,
    primary key (operation_id, lease_id)
);
insert into agent_deleted_workspace_gc(operation_id, conversation_id, turn_id, resource_id, lease_id)
select operation_id, conversation_id, turn_id, manuscript_id, lease_id
from agent_deleted_workspace_gc_0250;
drop table agent_deleted_workspace_gc_0250;

-- 6. agent_change_sets (manuscript_id -> resource_id)
create temporary table agent_change_sets_0250 as
select id, conversation_id, request_id, turn_id, context_snapshot_id, manuscript_id,
       lease_id, manifest_hash, inventory_hash, schema_version, status, created_at, baseline_json
from agent_change_sets;
drop table agent_change_sets;
create table agent_change_sets (
    id text primary key,
    conversation_id text not null,
    request_id text not null,
    turn_id text not null,
    context_snapshot_id text not null,
    resource_id text not null,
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
insert into agent_change_sets(id, conversation_id, request_id, turn_id, context_snapshot_id, resource_id,
       lease_id, manifest_hash, inventory_hash, schema_version, status, created_at, baseline_json)
select id, conversation_id, request_id, turn_id, context_snapshot_id, manuscript_id,
       lease_id, manifest_hash, inventory_hash, schema_version, status, created_at, baseline_json
from agent_change_sets_0250;
drop table agent_change_sets_0250;

create index agent_change_sets_history_idx
    on agent_change_sets(conversation_id, resource_id, created_at desc, id desc);
create trigger agent_change_set_baseline_immutable
before update of baseline_json on agent_change_sets
begin select raise(abort, 'immutable proposal baseline'); end;
create trigger agent_change_sets_immutable
before update of id, conversation_id, request_id, turn_id, context_snapshot_id,
    resource_id, lease_id, manifest_hash, inventory_hash, schema_version, created_at
on agent_change_sets
begin select raise(abort, 'immutable change set'); end;
create trigger agent_change_sets_submission_insert
before insert on agent_change_sets
when not exists(select 1 from agent_submissions s
    where s.conversation_id=new.conversation_id and s.request_id=new.request_id
      and s.turn_id=new.turn_id and s.context_snapshot_id=new.context_snapshot_id)
begin select raise(abort, 'missing proposal submission'); end;

-- 7. agent_editor_restorations_admission without plugin table crossing
drop trigger if exists agent_editor_restorations_admission;
create trigger agent_editor_restorations_admission
before insert on agent_editor_restorations
when new.result_revision is not null or not exists(
    select 1 from agent_proposal_application_files f
    join agent_proposal_applications a on a.id=f.application_id
    where f.application_id=new.application_id and f.relative_path=new.relative_path
      and a.status='recovery_required' and f.target_kind='editor' and f.phase='acknowledged'
      and ((f.expected_editor_session=new.editor_session and f.result_editor_revision=new.expected_revision)
        or (a.direction='undo' and f.expected_editor_session!=new.editor_session
          and exists(select 1 from agent_proposal_undos u
            join agent_proposal_applications original on original.id=u.original_operation_id
            join agent_change_sets source on source.id=a.change_set_id
            where u.operation_id=a.id and original.direction='apply' and original.status='applied'))
        or (a.direction='apply' and f.expected_editor_session!=new.editor_session
          and exists(select 1 from agent_change_sets source
            join agent_change_set_files cf on cf.change_set_id=source.id and cf.relative_path=f.relative_path
            where source.id=a.change_set_id)))
)
begin select raise(abort,'editor restoration requires confirmed edit and recovery owner'); end;

-- 8. writing_agent_file_deliveries -> agent_workspace_file_deliveries
create table agent_workspace_file_deliveries (
    id integer primary key autoincrement,
    conversation_id text not null,
    request_id text not null,
    resource_id text not null,
    settled integer not null default 0 check(settled in (0,1)),
    unique(conversation_id, request_id),
    foreign key(conversation_id, request_id)
        references agent_execution_workspaces(conversation_id, request_id) on delete cascade
);
insert into agent_workspace_file_deliveries(id, conversation_id, request_id, resource_id, settled)
select id, conversation_id, request_id, manuscript_id, settled
from writing_agent_file_deliveries;
drop table writing_agent_file_deliveries;
create index agent_workspace_file_deliveries_pending
    on agent_workspace_file_deliveries(resource_id, settled, id);
create trigger agent_workspace_file_delivery_prepared
after insert on agent_execution_workspaces
begin
    insert into agent_workspace_file_deliveries(conversation_id, request_id, resource_id)
    values(new.conversation_id, new.request_id, new.resource_id);
end;

-- 9. writing_agent_delivery_proofs -> agent_workspace_delivery_proofs
create table agent_workspace_delivery_proofs (
    delivery_id text primary key check(length(delivery_id)=36),
    conversation_id text not null check(length(conversation_id)=36),
    request_id text not null check(length(request_id)=36),
    turn_id text not null check(length(turn_id)=36),
    context_snapshot_id text not null check(length(context_snapshot_id)=36),
    resource_id text not null,
    lease_id text not null check(length(lease_id)=36),
    manifest_hash text not null check(length(manifest_hash)=64),
    proof_json text not null check(json_valid(proof_json)),
    unique(conversation_id, request_id, lease_id)
);
insert into agent_workspace_delivery_proofs(delivery_id, conversation_id, request_id, turn_id,
       context_snapshot_id, resource_id, lease_id, manifest_hash, proof_json)
select delivery_id, conversation_id, request_id, turn_id,
       context_snapshot_id, manuscript_id, lease_id, manifest_hash, proof_json
from writing_agent_delivery_proofs;

-- 10. writing_agent_delivery_tool_calls -> agent_workspace_delivery_tool_calls
create table agent_workspace_delivery_tool_calls (
    delivery_id text primary key references agent_workspace_delivery_proofs(delivery_id) on delete cascade,
    item_id text not null check(length(item_id)=36),
    call_id text not null check(length(call_id)=36),
    unique(call_id)
);
insert into agent_workspace_delivery_tool_calls(delivery_id, item_id, call_id)
select delivery_id, item_id, call_id
from writing_agent_delivery_tool_calls;

-- 11. writing_agent_delivery_results -> agent_workspace_delivery_results
create table agent_workspace_delivery_results (
    delivery_id text primary key references agent_workspace_delivery_tool_calls(delivery_id) on delete cascade,
    result_item_id text not null unique check(length(result_item_id)=36)
);
insert into agent_workspace_delivery_results(delivery_id, result_item_id)
select delivery_id, result_item_id
from writing_agent_delivery_results;

-- 12. writing_agent_workspace_generations -> agent_workspace_generations
create table agent_workspace_generations (
    conversation_id text not null,
    request_id text not null,
    generation integer not null check(generation between 1 and 2147483647),
    turn_id text not null,
    context_snapshot_id text not null,
    resource_id text not null,
    lease_id text not null unique,
    manifest_hash text not null check(length(manifest_hash)=64),
    manifest_json text not null check(json_valid(manifest_json)),
    predecessor_delivery_id text not null unique references agent_workspace_delivery_results(delivery_id) on delete cascade,
    state text not null default 'preparing' check(state in ('preparing','prepared','approved','revoked')),
    primary key(conversation_id,request_id,generation),
    foreign key(conversation_id,request_id) references agent_submissions(conversation_id,request_id) on delete cascade
);
insert into agent_workspace_generations(conversation_id, request_id, generation, turn_id,
       context_snapshot_id, resource_id, lease_id, manifest_hash, manifest_json,
       predecessor_delivery_id, state)
select conversation_id, request_id, generation, turn_id,
       context_snapshot_id, manuscript_id, lease_id, manifest_hash, manifest_json,
       predecessor_delivery_id, state
from writing_agent_workspace_generations;

-- Drop superseded writing_agent_* tables and triggers in dependency order
drop trigger if exists writing_agent_workspace_generation_turn_finished;
drop table writing_agent_workspace_generations;
drop table writing_agent_delivery_results;
drop table writing_agent_delivery_tool_calls;
drop table writing_agent_delivery_proofs;

-- Recreate indexes and triggers on agent_workspace_delivery_* and agent_workspace_generations
create trigger agent_workspace_delivery_proofs_immutable
before update on agent_workspace_delivery_proofs
begin select raise(abort, 'delivery proof is immutable'); end;
create trigger agent_workspace_delivery_proofs_no_delete
before delete on agent_workspace_delivery_proofs
when exists(select 1 from agent_submissions where conversation_id=old.conversation_id and request_id=old.request_id)
begin select raise(abort, 'delivery proof cannot be deleted'); end;

create trigger agent_workspace_delivery_tool_calls_immutable
before update on agent_workspace_delivery_tool_calls
begin select raise(abort, 'delivery tool call is immutable'); end;
create trigger agent_workspace_delivery_tool_calls_no_delete
before delete on agent_workspace_delivery_tool_calls
when exists(select 1 from agent_workspace_delivery_proofs where delivery_id=old.delivery_id)
begin select raise(abort, 'delivery tool call cannot be deleted'); end;

create trigger agent_workspace_delivery_results_immutable
before update on agent_workspace_delivery_results
begin select raise(abort, 'delivery result is immutable'); end;
create trigger agent_workspace_delivery_results_no_delete
before delete on agent_workspace_delivery_results
when exists(select 1 from agent_workspace_delivery_tool_calls where delivery_id=old.delivery_id)
begin select raise(abort, 'delivery result cannot be deleted'); end;

create unique index agent_workspace_generation_active
on agent_workspace_generations(conversation_id,request_id)
where state!='revoked';
create trigger agent_workspace_generation_identity_immutable
before update of conversation_id,request_id,generation,turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,manifest_json,predecessor_delivery_id on agent_workspace_generations
begin select raise(abort,'workspace generation identity is immutable'); end;
create trigger agent_workspace_generation_no_delete
before delete on agent_workspace_generations
when exists(select 1 from agent_submissions where conversation_id=old.conversation_id and request_id=old.request_id)
begin select raise(abort,'workspace generation cannot be deleted'); end;
create trigger agent_workspace_generation_state_guard
before update of state on agent_workspace_generations
when not (new.state=old.state or new.state='revoked'
    or (old.state='preparing' and new.state='prepared')
    or (old.state='prepared' and new.state='approved'))
begin select raise(abort,'invalid workspace generation state'); end;
create trigger agent_workspace_generation_turn_finished
after insert on agent_journal_records
when json_extract(new.payload_json,'$.payload.type')='turnFinished'
begin
    update agent_workspace_generations set state='revoked'
    where conversation_id=new.conversation_id and turn_id=json_extract(new.payload_json,'$.payload.turnId');
end;

-- 13. Clear obsolete adoption and crossing records for reclaimed Core tables and removed crossing
delete from plugin_data_adoptions
where table_name in (
    'agent_git_workspaces',
    'writing_agent_delivery_proofs',
    'writing_agent_delivery_results',
    'writing_agent_delivery_tool_calls',
    'writing_agent_file_deliveries',
    'writing_agent_workspace_generations'
);
delete from plugin_data_crossings
where table_name in (
    'agent_git_workspaces',
    'writing_agent_delivery_proofs',
    'writing_agent_delivery_results',
    'writing_agent_delivery_tool_calls',
    'writing_agent_file_deliveries',
    'writing_agent_workspace_generations',
    'writing_document_checkpoints'
);
