-- Migration 247: allow plugin-declared scope item kinds in `ai_scope_items`.
-- Scope item kinds follow the declared-kind identifier shape
-- (`[A-Za-z][A-Za-z0-9_.:-]{0,63}`) established by migrations 245 and 246.
-- Foreign keys are disabled only for the rebuild and checked before commit.
create temporary table ai_scope_items_0247 as
select id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
       object_revision, snapshot_hash, created_at
from ai_scope_items;
drop table ai_scope_items;
create table "ai_scope_items" (
    id text primary key,
    run_id text not null references ai_runs(id) on delete cascade,
    ordinal integer not null check(ordinal >= 0),
    item_kind text not null check (
        length(item_kind) between 1 and 64
        and item_kind glob '[A-Za-z]*'
        and item_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    object_id text not null,
    parent_object_id text,
    content_sha256 text,
    object_revision integer,
    snapshot_hash text not null check(length(snapshot_hash) = 64),
    created_at text not null,
    unique(run_id, ordinal),
    unique(run_id, item_kind, object_id),
    check(content_sha256 is null or length(content_sha256) = 64),
    check(object_revision is null or object_revision >= 0)
);
insert into ai_scope_items(id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
       object_revision, snapshot_hash, created_at)
select id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
       object_revision, snapshot_hash, created_at
from ai_scope_items_0247;
drop table ai_scope_items_0247;
create index ai_scope_items_run_idx on ai_scope_items(run_id, ordinal);
