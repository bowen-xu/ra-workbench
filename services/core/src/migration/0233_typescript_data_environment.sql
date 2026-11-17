-- An explicit writer generation prevents a v232 runtime reopening this pair.
-- Original domain tables, migration bytes and operation receipts are retained.
create table data_runtime_environments (
    singleton integer primary key check(singleton = 1),
    format_version integer not null check(format_version = 1),
    minimum_writer_generation integer not null check(minimum_writer_generation >= 1),
    migration_id text not null check(length(migration_id) = 36),
    epoch text not null check(length(epoch) = 36),
    source_schema_version integer not null check(source_schema_version >= 0),
    accepted_position integer not null check(accepted_position >= 0),
    snapshot_sha256 text not null check(length(snapshot_sha256) = 64),
    generation_directory text not null,
    state text not null check(state in ('retired', 'active'))
);
