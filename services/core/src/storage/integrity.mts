import {createHash} from 'node:crypto';
import {StorageError} from './error.mts';
import type {Connection} from './connection.mts';
import {MIGRATIONS} from './migrations.mts';

export async function tableExists(connection: Connection, table: string): Promise<boolean> {
  const row=await connection.get("select exists(select 1 from sqlite_master where type = 'table' and name = ?1) as present", table);return row?.present===1||row?.present===1n;
}
export function migrationChecksum(statements: string): string {return createHash('sha256').update(statements).digest('hex');}

export async function isKnownMigrationChecksumChange(_connection: Connection, _version: number, _recorded: string, _current: string): Promise<boolean> {
  return false;
}

export async function verifyRecordedMigrationChecksum(connection: Connection, version: number, statements: string): Promise<void> {
  if (!await tableExists(connection, 'migration_checksums')) return;
  const row = await connection.get('select sha256 from migration_checksums where version = ?1', version);
  const current = migrationChecksum(statements);
  if (row && row.sha256 !== current && !await isKnownMigrationChecksumChange(connection, version, String(row.sha256), current)) {
    throw new StorageError('MigrationIntegrity', '迁移 ' + version + ' 的内容与首次记录的校验和不一致（数据库记录：' + String(row.sha256) + '；当前构建：' + current + '）');
  }
}

export async function recordMigrationChecksum(connection: Connection, version: number, statements: string): Promise<void> {
  if (await tableExists(connection, 'migration_checksums')) await connection.run(
    "insert into migration_checksums (version, sha256, recorded_at) values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) on conflict(version) do nothing",
    version, migrationChecksum(statements));
}

export async function backfillMigrationChecksums(connection: Connection): Promise<void> {
  for (const {version, sql} of MIGRATIONS) {
    const row = await connection.get('select exists(select 1 from schema_migrations where version = ?1) as present', version);
    if (row?.present === 1 || row?.present === 1n) await recordMigrationChecksum(connection, version, sql);
  }
}

export async function validateAiCandidateSchema(connection: Connection): Promise<void> {
  const table = 'ai_candidate_summary_versions';
  if (!await tableExists(connection, table)) throw new StorageError('MigrationIntegrity', '关键表 ' + table + ' 缺失');
  const columns = (await connection.all('pragma table_info(ai_candidate_summary_versions)')).map(row => String(row.name)).sort();
  const expected = ['candidate_id','candidate_revision','created_at','discarded_at','id','idempotency_key','is_selected','source_kind','summary_text','version'].sort();
  if (JSON.stringify(columns) !== JSON.stringify(expected)) throw new StorageError('MigrationIntegrity', '关键表 ' + table + ' 的列定义不完整');
  for (const index of ['ai_candidate_summary_versions_selected_idx','ai_candidate_summary_versions_candidate_idx']) {
    const row = await connection.get("select exists(select 1 from sqlite_master where type = 'index' and name = ?1 and tbl_name = ?2) as present", index, table);
    if (row?.present !== 1 && row?.present !== 1n) throw new StorageError('MigrationIntegrity', '关键索引 ' + index + ' 缺失');
  }
  const foreignKeys = new Set((await connection.all('pragma foreign_key_list(ai_candidate_summary_versions)')).map(row => [row.table,row.from,row.to].join('|')));
  const wanted = ['ai_candidate_revisions|candidate_id|candidate_id','ai_candidate_revisions|candidate_revision|revision','ai_candidates|candidate_id|id'];
  if (foreignKeys.size !== wanted.length || wanted.some(key => !foreignKeys.has(key))) throw new StorageError('MigrationIntegrity', '关键表 ' + table + ' 的外键定义不完整');
  const violations = await connection.all('pragma foreign_key_check(ai_candidate_summary_versions)');
  if (violations.length) throw new StorageError('MigrationIntegrity', '关键表 ' + table + ' 存在 ' + violations.length + ' 个外键错误');
}
