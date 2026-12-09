-- Migration 248: generalize `project_items` into typed opaque project member
-- references (`project_id`, `item_kind`, `item_id`) and publish `item_kind` on
-- `core_project_members_v1`. Existing rows default to `item_kind = 'source'`
-- and keep the original first three view columns for backward compatibility.
-- Foreign keys are disabled only for the rebuild and checked before commit.
create temporary table project_items_0248 as
select project_id, item_id, added_at from project_items;
drop table project_items;
create table "project_items" (
    project_id text not null references research_projects(id) on delete cascade,
    item_kind text not null default 'source' check (
        length(item_kind) between 1 and 64
        and item_kind glob '[A-Za-z]*'
        and item_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    item_id text not null check (length(trim(item_id)) > 0),
    added_at text not null,
    primary key(project_id, item_kind, item_id)
);
insert into project_items(project_id, item_kind, item_id, added_at)
select project_id, 'source', item_id, added_at from project_items_0248;
drop table project_items_0248;
create index project_items_item_idx on project_items(item_id);
create index project_items_kind_item_idx on project_items(item_kind, item_id);

drop view core_project_members_v1;
create view core_project_members_v1 as
select project_id, item_id, added_at, item_kind
from project_items;
