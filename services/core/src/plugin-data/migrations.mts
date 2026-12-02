import type {Connection} from '../storage/connection.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import type {PluginData} from './declaration.mts';
import {PluginDataError} from './errors.mts';

/** Usable this run, or refused with the reason. A refused plugin keeps its data;
 * Core and other plugins start normally. */
export type PluginSchemaStatus = {readonly kind: 'ready'; readonly version: number; readonly objects: readonly string[]} | {readonly kind: 'refused'; readonly error: PluginDataError};

async function recorded(connection: Connection, pluginId: string): Promise<Map<number, string>> {
  const rows = await connection.all('select version, sha256 from plugin_data_migrations where plugin_id = ?1 order by version', pluginId);
  return new Map(rows.map(row => [Number(row.version), String(row.sha256)]));
}
/** Pending migrations of plugins that are not refused for another reason. */
export async function hasPendingPluginMigrations(connection: Connection, plugins: readonly PluginData[]): Promise<boolean> {
  for (const plugin of plugins) {
    const applied = await recorded(connection, plugin.pluginId);
    if (plugin.migrations.some(migration => !applied.has(migration.version))) return true;
    const adopted = await adoptions(connection);
    if (plugin.adopts.some(table => adopted.get(table) !== plugin.pluginId)) return true;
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
  // A table two selected plugins both want is granted to neither, whatever
  // their order.
  const claims = new Map<string, number>(), recorded = plugins.some(plugin => plugin.adopts.length > 0) ? await adoptions(connection) : new Map<string, string>();
  for (const plugin of plugins) for (const table of plugin.adopts) if (!recorded.has(table)) claims.set(table, (claims.get(table) ?? 0) + 1);
  for (const plugin of plugins) {
    const contested = plugin.adopts.find(table => (claims.get(table) ?? 0) > 1);
    statuses.set(plugin.pluginId, contested !== undefined
      ? refuse('plugin_data_adoption_conflict', '两个插件都要接管同一张表，均未启用数据。', plugin, {table: contested})
      : await migrateOne(connection, plugin, (prefixes.get(plugin.prefix) ?? 0) > 1));
  }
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
  let objects: readonly string[];
  try {objects = await adopt(connection, plugin);}
  catch (cause) {
    if (cause instanceof PluginDataError) return {kind: 'refused', error: cause};
    throw cause;
  }
  const pending = plugin.migrations.filter(migration => !applied.has(migration.version));
  if (pending.length > 0 && connection.pluginPolicy === undefined) return refuse('plugin_data_policy_unavailable', '当前数据库连接不能限制插件语句。', plugin);
  for (const migration of pending) {
    try {await applyOne(connection, plugin, objects, migration.version, migration.sql, migration.sha256);}
    catch (cause) {
      const unknown = cause instanceof CommitUnknown;
      return {kind: 'refused', error: new PluginDataError('plugin_data_migration_failed', unknown ? '插件数据迁移的提交结果未确认，下次启动时核对。' : '插件数据迁移失败，已回滚。',
        unknown ? 'unknown' : 'rolledBack',
        {pluginId: plugin.pluginId, packageKey: plugin.packageKey, version: migration.version,
          databaseError: SafeDatabaseError.sql('plugin-migration', unknown ? cause.cause : cause).toJSON()}, {cause})};
    }
  }
  // A migration may have added indexes or triggers to adopted tables.
  return {kind: 'ready', version: latest, objects: await adoptedObjects(connection, plugin.pluginId)};
}
async function applyOne(connection: Connection, plugin: PluginData, objects: readonly string[], version: number, sql: string, sha256: string): Promise<void> {
  await connection.exec('begin immediate');
  try {
    await connection.pluginPolicy!({prefix: plugin.prefix, mode: 'migration', access: 'write', objects});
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

async function adoptions(connection: Connection): Promise<Map<string, string>> {
  const rows = await connection.all('select table_name, plugin_id from plugin_data_adoptions');
  return new Map(rows.map(row => [String(row.table_name), String(row.plugin_id)]));
}
/** Adopted tables of the plugin with their indexes and triggers. */
async function adoptedObjects(connection: Connection, pluginId: string): Promise<readonly string[]> {
  const rows = await connection.all(`select lower(name) as name from sqlite_master where name not like 'sqlite\\_%' escape '\\'
    and tbl_name in (select table_name from plugin_data_adoptions where plugin_id = ?1)`, pluginId);
  return [...new Set(rows.map(row => String(row.name)))].sort();
}
const mentions = (sql: string, name: string): boolean => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, 'iu').test(sql);

/** Grants the declared tables when they exist, belong to no other plugin and
 * form an island: no foreign key, trigger or view connects them with a table
 * the plugin does not own. Returns the plugin's adopted objects. */
async function adopt(connection: Connection, plugin: PluginData): Promise<readonly string[]> {
  const recorded = await adoptions(connection), wanted = plugin.adopts.filter(table => recorded.get(table) !== plugin.pluginId);
  const fail = (code: string, message: string, table: string): never => {
    throw new PluginDataError(code, message, 'notStarted', {pluginId: plugin.pluginId, packageKey: plugin.packageKey, table});
  };
  for (const table of wanted) {
    const owner = recorded.get(table);
    if (owner !== undefined) fail('plugin_data_adoption_conflict', '这张表已由另一个插件接管。', table);
  }
  if (wanted.length > 0) {
    const schema = await connection.all("select type, name, tbl_name, coalesce(sql, '') as sql from sqlite_master where name not like 'sqlite\\_%' escape '\\'");
    const tables = schema.filter(row => row.type === 'table').map(row => String(row.name));
    const owned = new Set([...plugin.adopts, ...[...recorded].filter(([, owner]) => owner === plugin.pluginId).map(([table]) => table)]);
    const own = (name: string): boolean => owned.has(name) || name.toLowerCase().startsWith(plugin.prefix);
    for (const table of wanted) if (!tables.includes(table)) fail('plugin_data_adoption_missing', '要接管的表不存在。', table);
    for (const table of tables) {
      for (const key of await connection.all('select "table" as target from pragma_foreign_key_list(?1)', table)) {
        if (own(table) !== own(String(key.target))) fail('plugin_data_adoption_coupled', '要接管的表与插件以外的表有外键关联。', own(table) ? table : String(key.target));
      }
    }
    for (const row of schema.filter(item => item.type === 'trigger' || item.type === 'view')) {
      const sql = String(row.sql), subject = String(row.tbl_name);
      const outside = tables.filter(table => !own(table) && table !== subject && mentions(sql, table));
      const inside = tables.filter(table => own(table) && table !== subject && mentions(sql, table));
      if (row.type === 'view' ? inside.length > 0 || own(subject) : own(subject) ? outside.length > 0 : inside.length > 0)
        fail('plugin_data_adoption_coupled', '要接管的表与插件以外的触发器或视图关联。', String(row.name));
    }
    await connection.exec('begin immediate');
    try {
      for (const table of wanted) await connection.run("insert into plugin_data_adoptions (table_name, plugin_id, adopted_at) values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", table, plugin.pluginId);
      await connection.exec('commit');
    } catch (cause) {if (connection.inTransaction) await connection.exec('rollback'); throw cause;}
  }
  return adoptedObjects(connection, plugin.pluginId);
}
