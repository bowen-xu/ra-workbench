import {createHash} from 'node:crypto';
import {StorageError} from './error.mts';
import type {Connection} from './connection.mts';
import {MIGRATIONS} from './migrations.mts';

const historicChecksums: Readonly<Record<number, readonly [string, string]>> = {
  63: ['279d69137ddccd449e801429f99462cbff2da17c812c44b972016564d0219d05', '003aa681fdf1c0e44d4bd93b201c5a908c378a69dc8677355d4f05c2208e4551'],
  114: ['42f00e2d7ebec85129f493ad665cff5e13a6b22cdb4fcfff10fcc97bf9e985f5', 'db9b6eea85eea41d6e8658d2bf058980f0827b678815cde191bfe089b366c435'],
  118: ['e9b9421430411680fdc518034a3cf00c63246bcd7621ec9716cf93520a1932b7', '6be120040299e7033fc2a6568e7b6e7cfe23d37fbaf173f8f5fcccc2be139278'],
  136: ['f720122dafd68e14302352941e8987bea4922bf0c4798fbf99a913e12b7be463', 'bd3be6e33b9eac03736470114ebf563a55dc8cc698bb64c0c7be038ff4717467'],
  143: ['4c772a1ce2bccc8ac95feebf4e0437b4518cedf4dc4f53cec03c5738ec8d7482', '0ae1becddfb7faa5f226352dc3004de5ebb68692a29b81ca3082912dece2e087'],
  147: ['a0b376c0cd3b74b92b35e20563515b151e1376b909fb66f16859c066881ccd0d', 'bd009123cb810d7d3bba6365186da07df4652aed80a3a7a29dc7c31a2aeb7077'],
  184: ['7248840b62df4b0e4d6e4ace7eb96f7278f32289d2a4ef0a478548d5ad85fc54', 'bb2948706fedca09d9229d43d74772c3911ac3ac7f1ef4cde8c7b24d23573cef'],
};

export async function tableExists(connection: Connection, table: string): Promise<boolean> {
  const row=await connection.get("select exists(select 1 from sqlite_master where type = 'table' and name = ?1) as present", table);return row?.present===1||row?.present===1n;
}
export function migrationChecksum(statements: string): string {return createHash('sha256').update(statements).digest('hex');}

export async function isKnownMigrationChecksumChange(connection: Connection, version: number, recorded: string, current: string): Promise<boolean> {
  const known = historicChecksums[version];
  if (known && recorded === known[0] && current === known[1]) return true;
  if (version === 110 && recorded === '23ab9589f76abe3f71a633c498a24f045dc1ffd6ebb687ffd5111af12d49790e') {
    try {return await tableExists(connection, 'agent_force_delete_markers');} catch {return false;}
  }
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
