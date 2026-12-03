-- Migration 242: drop the remaining two cross-plugin foreign keys
-- (citation_bindings.literature_item_id and
-- manuscript_bibliography_entries.literature_item_id -> bibliographic_items).
-- Both ON DELETE SET NULL rules are enforced in the same transaction by Core's
-- plugin delete notification mechanism; citation_binding_source_removed still
-- fires when literature_item_id is updated to null.

create table citation_bindings_new (
    manuscript_id text not null references manuscripts(id) on delete cascade,
    literature_item_id text,
    source_item_id text not null,
    citation_key text not null check(length(citation_key) between 1 and 128),
    bibtex_entry text not null,
    state text not null default 'active' check(state in ('active', 'missing_source')),
    pinned_at text not null,
    updated_at text not null,
    primary key (manuscript_id, source_item_id),
    unique (manuscript_id, citation_key)
);

insert into citation_bindings_new (
    manuscript_id, literature_item_id, source_item_id, citation_key,
    bibtex_entry, state, pinned_at, updated_at
)
select
    manuscript_id, literature_item_id, source_item_id, citation_key,
    bibtex_entry, state, pinned_at, updated_at
from citation_bindings;

drop table citation_bindings;
alter table citation_bindings_new rename to citation_bindings;

create index citation_bindings_key_idx
    on citation_bindings(manuscript_id, citation_key);

create trigger citation_binding_source_removed
after update of literature_item_id on citation_bindings
when new.literature_item_id is null
begin
    update citation_bindings set state = 'missing_source',
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where manuscript_id = new.manuscript_id and source_item_id = new.source_item_id;
end;

create table manuscript_bibliography_entries_new (
    id text primary key,
    manuscript_id text not null references manuscripts(id) on delete cascade,
    citation_key text not null,
    original_key text not null,
    original_bibtex text not null,
    imported_draft_json text not null,
    bibtex_entry text not null,
    literature_item_id text,
    library_snapshot_json text,
    unique (manuscript_id, citation_key)
);

insert into manuscript_bibliography_entries_new (
    id, manuscript_id, citation_key, original_key, original_bibtex,
    imported_draft_json, bibtex_entry, literature_item_id, library_snapshot_json
)
select
    id, manuscript_id, citation_key, original_key, original_bibtex,
    imported_draft_json, bibtex_entry, literature_item_id, library_snapshot_json
from manuscript_bibliography_entries;

drop table manuscript_bibliography_entries;
alter table manuscript_bibliography_entries_new rename to manuscript_bibliography_entries;
