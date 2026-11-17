import {createHash} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {DataRuntimeError} from './contracts.mts';
import {VERSION_THREE} from './sqlite-log-schema-three.mts';

type Connection = Awaited<ReturnType<typeof sqlite3.open>>;

// Version 1 is the deployed stage-two definition in sqlite-log.mts. Keep it
// byte-stable. This numbered migration adds durable import provenance.
const VERSION_TWO = `
alter table log_state add column import_migration_id text;
alter table log_state add column import_snapshot_sha256 text;
alter table log_state add column import_position integer not null default 0
  check(import_position>=0 and import_position<=accepted);
create table log_schema_migrations(version integer primary key,sha256 text not null);
`;
const VERSION_TWO_HASH = createHash('sha256').update(VERSION_TWO).digest('hex');

export async function migrateLogSchema(database: Connection): Promise<void> {
  const version = Number((await database.get('pragma user_version'))?.user_version);
  if (version > 3 || version < 0) throw new DataRuntimeError('data_log_schema_unsupported');
  if (version < 2) {
    const columns = (await database.all('pragma table_info(log_state)')).map(row => row.name);
    if (columns.join(',') !== 'singleton,schema_version,epoch,accepted,synced,compacted') {
      throw new DataRuntimeError('data_log_schema_unsupported');
    }
    await database.exec('pragma synchronous=full');
    await database.transaction(async transaction => {
      await transaction.exec(VERSION_TWO);
      await transaction.run('insert into log_schema_migrations values (2,?)', VERSION_TWO_HASH);
      await transaction.exec('pragma user_version=2');
    });
    await database.exec('pragma synchronous=normal');
  }
  const receipt = await database.get('select sha256 from log_schema_migrations where version=2');
  if (receipt?.sha256 !== VERSION_TWO_HASH) throw new DataRuntimeError('data_log_schema_checksum_mismatch');
  const thirdHash = createHash('sha256').update(VERSION_THREE).digest('hex');
  if (version < 3) {
    await database.exec('pragma synchronous=full');
    await database.transaction(async transaction => {
      await transaction.exec(VERSION_THREE);
      await transaction.run('insert into log_schema_migrations values (3,?)', thirdHash);
      await transaction.exec('pragma user_version=3');
    });
    await database.exec('pragma synchronous=normal');
  }
  const third = await database.get('select sha256 from log_schema_migrations where version=3');
  if (third?.sha256 !== thirdHash) throw new DataRuntimeError('data_log_schema_checksum_mismatch');
  const unknown = await database.get('select count(*) as count from log_schema_migrations where version not in (2,3)');
  if (Number(unknown?.count) !== 0) throw new DataRuntimeError('data_log_schema_unsupported');
}
