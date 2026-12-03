-- Migration 243: publish Core-owned read-only views for plugin SQL statements
-- declared under `data.reads` (ADR 0017 §4.2). Plugins read Core metadata
-- exclusively through these views instead of accessing Core base tables.

create view core_tags_v1 as
select id, name
from tags;

create view core_content_objects_v1 as
select sha256, mime_type, byte_size, created_at
from content_objects;

create view core_projects_v1 as
select id, title, summary, created_at
from research_projects;

create view core_project_members_v1 as
select project_id, item_id, added_at
from project_items;

create view core_note_pages_v1 as
select id, title, parent_page_id, position, status, is_favorite, revision,
       created_at, updated_at, trashed_at, document_title
from note_pages;

create view core_note_blocks_v1 as
select id, scope_kind, page_id, parent_block_id, position, block_type,
       props_json, content_json, plain_text, revision, status, is_favorite,
       created_at, updated_at, trashed_at
from note_blocks;
