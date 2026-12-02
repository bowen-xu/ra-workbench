-- Plugins bring their own schema. Core records which of a plugin's migrations
-- ran, with their digests, and the results of plugin write operations so a
-- retried request returns its first result.
create table plugin_data_migrations (
    plugin_id text not null check (length(plugin_id) between 1 and 128),
    version integer not null check (version >= 1),
    sha256 text not null check (length(sha256) = 64),
    applied_at text not null,
    primary key (plugin_id, version)
) without rowid;

create table plugin_operation_receipts (
    plugin_id text not null check (length(plugin_id) between 1 and 128),
    request_id text not null check (length(request_id) between 1 and 128),
    operation text not null,
    payload_sha256 text not null check (length(payload_sha256) = 64),
    result_json text not null check (json_valid(result_json)),
    created_at text not null,
    primary key (plugin_id, request_id)
) without rowid;
create index plugin_operation_receipts_age on plugin_operation_receipts (plugin_id, created_at);
