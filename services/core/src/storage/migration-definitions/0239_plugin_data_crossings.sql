-- Core triggers and views that still reach a table a plugin took over. Core
-- records each one when the table is first taken over, refuses anything added
-- later and drops the record once a Core migration removes the object. An empty
-- table is the target state.
create table plugin_data_crossings (
    plugin_id text not null,
    kind text not null check (kind in ('trigger', 'view')),
    object_name text not null,
    table_name text not null,
    recorded_at text not null,
    primary key (plugin_id, object_name, table_name)
) without rowid;
