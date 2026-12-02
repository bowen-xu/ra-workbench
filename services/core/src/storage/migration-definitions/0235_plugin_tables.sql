-- Knowledge maps of the knowledge-map plugin. Core owns rows, revisions and
-- receipts; the plugin owns layout, theme and editing rules. Parents and
-- association ends are part of the edited document and may dangle.
create table knowledge_map_state (
    singleton integer primary key check (singleton = 1),
    legacy_imported integer not null check (legacy_imported in (0, 1)),
    themes_revision integer not null check (themes_revision >= 0)
);
insert into knowledge_map_state values (1, 0, 0);

create table knowledge_maps (
    id text primary key check (length(id) between 1 and 128),
    title text not null check (length(title) between 1 and 1024),
    description text not null,
    accent text not null,
    layout text check (layout in ('tree', 'graph')),
    settings_json text check (settings_json is null or json_valid(settings_json)),
    thumbnail_layout text check (thumbnail_layout in ('tree', 'graph')),
    thumbnail_x real,
    thumbnail_y real,
    thumbnail_width real check (thumbnail_width is null or thumbnail_width > 0),
    favorite integer check (favorite in (0, 1)),
    theme_json text check (theme_json is null or json_valid(theme_json)),
    revision integer not null check (revision >= 1),
    created_at text not null,
    updated_at text not null,
    check ((thumbnail_layout is null) = (thumbnail_x is null)
       and (thumbnail_layout is null) = (thumbnail_y is null)
       and (thumbnail_layout is null) = (thumbnail_width is null))
);

create table knowledge_map_nodes (
    map_id text not null references knowledge_maps(id) on delete cascade,
    id text not null check (length(id) between 1 and 128),
    ordinal integer not null check (ordinal >= 0),
    parent_id text,
    label text not null,
    x real not null,
    y real not null,
    expanded integer check (expanded in (0, 1)),
    graph_x real,
    graph_y real,
    pinned integer check (pinned in (0, 1)),
    style_json text check (style_json is null or json_valid(style_json)),
    branch_json text check (branch_json is null or json_valid(branch_json)),
    primary key (map_id, id),
    unique (map_id, ordinal),
    check ((graph_x is null) = (graph_y is null))
);

create table knowledge_map_associations (
    map_id text not null references knowledge_maps(id) on delete cascade,
    id text not null check (length(id) between 1 and 128),
    ordinal integer not null check (ordinal >= 0),
    from_node text not null,
    to_node text not null,
    primary key (map_id, id),
    unique (map_id, ordinal)
);

create table knowledge_map_references (
    map_id text not null references knowledge_maps(id) on delete cascade,
    id text not null check (length(id) between 1 and 128),
    ordinal integer not null check (ordinal >= 0),
    kind text not null check (kind in ('note', 'map', 'external')),
    target_id text not null,
    label text not null,
    created_at text not null,
    primary key (map_id, id),
    unique (map_id, ordinal)
);
create index knowledge_map_references_target_idx on knowledge_map_references(kind, target_id);

create table knowledge_map_themes (
    id text primary key check (length(id) between 1 and 128),
    ordinal integer not null unique check (ordinal >= 0),
    name text not null check (length(name) between 1 and 256),
    style_json text not null check (json_valid(style_json))
);

create table knowledge_map_commit_receipts (
    request_id text primary key check (length(request_id) between 1 and 128),
    fingerprint text not null check (length(fingerprint) = 64),
    result_json text not null check (json_valid(result_json)),
    sequence integer not null unique
);
