import type {Connection} from '../storage/connection.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import type {PluginData} from './declaration.mts';
import {PluginDataError} from './errors.mts';

/** Usable this run, or refused with the reason. A refused plugin keeps its data;
 * Core and other plugins start normally. */
export type PluginSchemaStatus = {readonly kind: 'ready'; readonly version: number} | {readonly kind: 'refused'; readonly error: PluginDataError};

async function recorded(connection: Connection, pluginId: string): Promise<Map<number, string>> {
  const rows = await connection.all('select version, sha256 from plugin_data_migrations where plugin_id = ?1 order by version', pluginId);
  return new Map(rows.map(row => [Number(row.version), String(row.sha256)]));
}
/** Pending migrations of plugins that are not refused for another reason. */
export async function hasPendingPluginMigrations(connection: Connection, plugins: readonly PluginData[]): Promise<boolean> {
  for (const plugin of plugins) {
    const applied = await recorded(connection, plugin.pluginId);
    if (plugin.migrations.some(migration => !applied.has(migration.version))) return true;
  }
  return false;
}
function refuse(code: string, message: string, plugin: PluginData, details: Record<string, string | number> = {}): PluginSchemaStatus {
  return {kind: 'refused', error: new PluginDataError(code, message, 'notStarted', {pluginId: plugin.pluginId, packageKey: plugin.packageKey, ...details})};
}

/** Runs each plugin's pending migrations in version order, one transaction
 * each, under the plugin's authorization. Recorded migrations must keep their
 * bytes, and a database newer than the package refuses the package. */
export async function migratePluginData(connection: Connection, plugins: readonly PluginData[]): Promise<ReadonlyMap<string, PluginSchemaStatus>> {
  const statuses = new Map<string, PluginSchemaStatus>();
  const prefixes = new Map<string, number>();
  for (const plugin of plugins) prefixes.set(plugin.prefix, (prefixes.get(plugin.prefix) ?? 0) + 1);
  for (const plugin of plugins) statuses.set(plugin.pluginId, await migrateOne(connection, plugin, (prefixes.get(plugin.prefix) ?? 0) > 1));
  return statuses;
}
async function migrateOne(connection: Connection, plugin: PluginData, sharedPrefix: boolean): Promise<PluginSchemaStatus> {
  if (sharedPrefix) return refuse('plugin_data_prefix_conflict', '两个插件的表名前缀相同，均未启用数据。', plugin, {prefix: plugin.prefix});
  const applied = await recorded(connection, plugin.pluginId), latest = plugin.migrations.at(-1)?.version ?? 0;
  const newest = Math.max(0, ...applied.keys());
  if (newest > latest) return refuse('plugin_data_schema_newer', '数据库中的插件数据比此插件包新，请安装更新的版本。', plugin, {databaseVersion: newest, packageVersion: latest});
  for (const migration of plugin.migrations) {
    const sha256 = applied.get(migration.version);
    if (sha256 !== undefined && sha256 !== migration.sha256)
      return refuse('plugin_data_migration_changed', '插件包中已执行过的迁移内容被修改。', plugin, {version: migration.version});
  }
  const pending = plugin.migrations.filter(migration => !applied.has(migration.version));
  if (pending.length > 0 && connection.pluginPolicy === undefined) return refuse('plugin_data_policy_unavailable', '当前数据库连接不能限制插件语句。', plugin);
  for (const migration of pending) {
    try {await applyOne(connection, plugin, migration.version, migration.sql, migration.sha256);}
    catch (cause) {
      const unknown = cause instanceof CommitUnknown;
      return {kind: 'refused', error: new PluginDataError('plugin_data_migration_failed', unknown ? '插件数据迁移的提交结果未确认，下次启动时核对。' : '插件数据迁移失败，已回滚。',
        unknown ? 'unknown' : 'rolledBack',
        {pluginId: plugin.pluginId, packageKey: plugin.packageKey, version: migration.version,
          databaseError: SafeDatabaseError.sql('plugin-migration', unknown ? cause.cause : cause).toJSON()}, {cause})};
    }
  }
  return {kind: 'ready', version: latest};
}
async function applyOne(connection: Connection, plugin: PluginData, version: number, sql: string, sha256: string): Promise<void> {
  await connection.exec('begin immediate');
  try {
    await connection.pluginPolicy!({prefix: plugin.prefix, mode: 'migration', access: 'write'});
    try {await connection.exec(sql);} finally {await connection.pluginPolicy!(null);}
    if (connection.inTransaction === false) throw new Error('plugin_data_migration_left_transaction');
    await connection.run("insert into plugin_data_migrations (plugin_id, version, sha256, applied_at) values (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
      plugin.pluginId, version, sha256);
  } catch (cause) {
    if (connection.inTransaction) await connection.exec('rollback');
    throw cause;
  }
  try {await connection.exec('commit');}
  catch (cause) {
    if (connection.inTransaction) {await connection.exec('rollback'); throw cause;}
    throw new CommitUnknown(cause);
  }
}
/** The commit failed after SQLite left the transaction. */
class CommitUnknown extends Error {
  constructor(override readonly cause: unknown) {super('plugin_data_migration_commit_unknown');}
}
