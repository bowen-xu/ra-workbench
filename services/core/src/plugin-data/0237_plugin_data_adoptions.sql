-- Tables created by frozen Core migrations and taken over by one plugin.
create table plugin_data_adoptions (
    table_name text primary key check (length(table_name) between 1 and 128),
    plugin_id text not null check (length(plugin_id) between 1 and 128),
    adopted_at text not null
) without rowid;
