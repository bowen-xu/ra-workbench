/** Numbered migration: SQLite INTEGER cannot represent the original full u64 position range. */
export const VERSION_THREE = `
alter table log_state rename to log_state_before_u64;
create table log_state (
  singleton integer primary key check(singleton=1),
  schema_version integer not null check(schema_version=1), epoch text not null,
  accepted text not null check(typeof(accepted)='text' and length(accepted)=20 and accepted not glob '*[^0-9]*' and accepted<='18446744073709551614'),
  synced text not null check(typeof(synced)='text' and length(synced)=20 and synced not glob '*[^0-9]*' and synced<=accepted),
  compacted text not null check(typeof(compacted)='text' and length(compacted)=20 and compacted not glob '*[^0-9]*' and compacted<=accepted),
  import_migration_id text, import_snapshot_sha256 text,
  import_position text not null default '00000000000000000000'
    check(typeof(import_position)='text' and length(import_position)=20 and import_position not glob '*[^0-9]*' and import_position<=accepted)
);
insert into log_state select singleton,schema_version,epoch,printf('%020d',accepted),printf('%020d',synced),printf('%020d',compacted),
  import_migration_id,import_snapshot_sha256,printf('%020d',import_position) from log_state_before_u64;
drop table log_state_before_u64;
alter table log_entries rename to log_entries_before_u64;
create table log_entries (
  position text primary key not null check(typeof(position)='text' and length(position)=20 and position not glob '*[^0-9]*'
    and position>'00000000000000000000' and position<='18446744073709551614'),
  payload blob not null, checksum blob not null check(length(checksum)=32)
);
insert into log_entries select printf('%020d',position),payload,checksum from log_entries_before_u64;
drop table log_entries_before_u64;
`;
