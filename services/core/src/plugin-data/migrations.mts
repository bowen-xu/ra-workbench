import {createHash} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import type {PluginData, PluginMigrationSummary} from './declaration.mts';
import {PluginDataError} from './errors.mts';
import {cteNames} from '../storage/plugin-sql-ctes.mts';
import {projectionRuntimeFor} from '../notes/catalog/text-projection.mts';

/** A Core trigger on a Core table, or a Core view, that still reaches a table
 * the plugin took over. Core records it when the table is first taken over,
 * refuses anything added later, and drops the record once a Core migration
 * removes the object. */
export interface PluginCrossing {readonly kind: 'trigger' | 'view'; readonly name: string; readonly table: string}
/** Usable this run, or refused with the reason. A refused plugin keeps its data;
 * Core and other plugins start normally. */
export type PluginSchemaStatus = {readonly kind: 'ready'; readonly version: number; readonly objects: readonly string[];
    /** Triggers on the plugin's tables whose statements are Core's, not the plugin's. */
    readonly hostTriggers: readonly string[];
    /** Names of common table expressions inside Core's host triggers, the views
     * they use and the Core views the plugin declares. They are host names for
     * every plugin statement, which may not define an expression of its own
     * under one of them. */
    readonly hostCtes?: readonly string[];
    /** Shadow tables of Core FTS5 virtual tables written by Core's host triggers. */
    readonly hostFtsShadows?: readonly string[];
    /** Parent key columns of Core tables the plugin's tables reference. */
    readonly references: readonly (readonly [string, string])[];
    /** Core triggers and views outside the plugin that still reach its tables. */
    readonly crossings: readonly PluginCrossing[]} | {readonly kind: 'refused'; readonly error: PluginDataError};
/** What the plugin may act on this run. */
interface GrantedObjects {readonly objects: readonly string[]; readonly hostTriggers: readonly string[]; readonly hostCtes?: readonly string[];
  readonly hostFtsShadows?: readonly string[];
  readonly references: readonly (readonly [string, string])[]; readonly crossings: readonly PluginCrossing[]}
interface SchemaRow {readonly type: string; readonly name: string; readonly tbl_name: string; readonly sql: string}

async function recorded(connection: Connection, pluginId: string): Promise<Map<number, string>> {
  const rows = await connection.all('select version, sha256 from plugin_data_migrations where plugin_id = ?1 order by version', pluginId);
  return new Map(rows.map(row => [Number(row.version), String(row.sha256)]));
}
const VERIFICATION_CACHE_FORMAT = 1;

function migrationSummaries(plugin: PluginData): readonly PluginMigrationSummary[] {
  return plugin.declaredMigrations ?? plugin.migrations;
}

export function computePluginSelectionFingerprint(plugins: readonly PluginData[], coreSchemaVersion: number): string {
  const ordered = [...plugins].sort((left, right) => left.pluginId < right.pluginId ? -1 : left.pluginId > right.pluginId ? 1 : 0);
  const payload = {
    formatVersion: VERIFICATION_CACHE_FORMAT,
    coreSchemaVersion,
    plugins: ordered.map(plugin => ({
      pluginId: plugin.pluginId,
      packageKey: plugin.packageKey,
      prefix: plugin.prefix,
      adopts: plugin.adopts,
      foreignKeyTargets: plugin.foreignKeyTargets,
      triggers: plugin.triggers,
      views: plugin.views,
      reads: plugin.reads,
      migrations: migrationSummaries(plugin).map(item => ({version: item.version, sha256: item.sha256})),
    })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function readSqliteSchemaVersion(connection: Connection): Promise<number | undefined> {
  const row = await connection.get('pragma schema_version');
  if (row === undefined) return undefined;
  const raw = row.schema_version;
  const parsed = typeof raw === 'bigint' ? Number(raw) : typeof raw === 'number' ? raw : Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function decodeCachedReadyStatus(value: unknown): Extract<PluginSchemaStatus, {kind: 'ready'}> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind !== 'ready' || typeof record.version !== 'number' || !Number.isSafeInteger(record.version) || record.version < 0) return undefined;
  if (!isStringArray(record.objects) || !isStringArray(record.hostTriggers)) return undefined;
  if (record.hostCtes !== undefined && !isStringArray(record.hostCtes)) return undefined;
  if (record.hostFtsShadows !== undefined && !isStringArray(record.hostFtsShadows)) return undefined;
  if (!Array.isArray(record.references) || !record.references.every(pair =>
    Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string')) return undefined;
  if (!Array.isArray(record.crossings) || !record.crossings.every(crossing =>
    typeof crossing === 'object' && crossing !== null && !Array.isArray(crossing)
    && ((crossing as Record<string, unknown>).kind === 'trigger' || (crossing as Record<string, unknown>).kind === 'view')
    && typeof (crossing as Record<string, unknown>).name === 'string'
    && typeof (crossing as Record<string, unknown>).table === 'string')) return undefined;
  return {
    kind: 'ready',
    version: record.version,
    objects: [...record.objects],
    hostTriggers: [...record.hostTriggers],
    ...(record.hostCtes === undefined ? {} : {hostCtes: [...record.hostCtes]}),
    ...(record.hostFtsShadows === undefined ? {} : {hostFtsShadows: [...record.hostFtsShadows]}),
    references: (record.references as readonly (readonly [string, string])[]).map(([table, column]) => [table, column] as const),
    crossings: (record.crossings as readonly PluginCrossing[]).map(item => ({kind: item.kind, name: item.name, table: item.table})),
  };
}

/**
 * Fast-path lookup for previously verified plugin schema statuses.
 * Bound to Core schema version, SQLite's native `PRAGMA schema_version` (which
 * increments on every DDL change, even external ones), and the canonical
 * plugin selection fingerprint. Returns undefined on any mismatch or corruption.
 */
export async function tryReadVerifiedPluginSchemas(
  connection: Connection,
  plugins: readonly PluginData[],
  options: {readonly coreSchemaVersion: number; readonly selectionComplete: boolean},
): Promise<ReadonlyMap<string, PluginSchemaStatus> | undefined> {
  if (!options.selectionComplete || plugins.length === 0) return undefined;
  const seenIds = new Set<string>(), seenPrefixes = new Set<string>();
  for (const plugin of plugins) {
    if (seenIds.has(plugin.pluginId) || seenPrefixes.has(plugin.prefix)) return undefined;
    seenIds.add(plugin.pluginId);
    seenPrefixes.add(plugin.prefix);
  }
  const sqliteSchemaVersion = await readSqliteSchemaVersion(connection);
  if (sqliteSchemaVersion === undefined) return undefined;
  let row: Record<string, unknown> | undefined;
  try {
    row = await connection.get(
      'select core_schema_version, sqlite_schema_version, selection_fingerprint, statuses_json from plugin_schema_verification_state where id = 1',
    );
  } catch {
    return undefined;
  }
  if (row === undefined) return undefined;
  const recordedCoreVersion = Number(row.core_schema_version);
  const recordedSqliteVersion = Number(row.sqlite_schema_version);
  const recordedFingerprint = typeof row.selection_fingerprint === 'string' ? row.selection_fingerprint : '';
  const statusesJson = typeof row.statuses_json === 'string' ? row.statuses_json : '';
  if (recordedCoreVersion !== options.coreSchemaVersion || recordedSqliteVersion !== sqliteSchemaVersion) return undefined;
  const expectedFingerprint = computePluginSelectionFingerprint(plugins, options.coreSchemaVersion);
  if (recordedFingerprint !== expectedFingerprint) return undefined;
  let parsed: unknown;
  try {parsed = JSON.parse(statusesJson);} catch {return undefined;}
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const entries = parsed as Record<string, unknown>;
  const keys = Object.keys(entries);
  if (keys.length !== seenIds.size) return undefined;
  const statuses = new Map<string, PluginSchemaStatus>();
  for (const plugin of plugins) {
    if (!Object.prototype.hasOwnProperty.call(entries, plugin.pluginId)) return undefined;
    const status = decodeCachedReadyStatus(entries[plugin.pluginId]);
    if (status === undefined) return undefined;
    statuses.set(plugin.pluginId, status);
  }
  return statuses;
}

/** Persists verified `ready` plugin schema statuses for future startups, or
 * clears stale state whenever selection is incomplete or any plugin was refused. */
export async function persistVerifiedPluginSchemas(
  connection: Connection,
  plugins: readonly PluginData[],
  statuses: ReadonlyMap<string, PluginSchemaStatus>,
  options: {readonly coreSchemaVersion: number; readonly selectionComplete: boolean},
): Promise<void> {
  const canPersist = options.selectionComplete
    && plugins.length > 0
    && statuses.size === plugins.length
    && [...statuses.values()].every(status => status.kind === 'ready');
  try {
    if (!canPersist) {
      await connection.run('delete from plugin_schema_verification_state where id = 1');
      return;
    }
    const sqliteSchemaVersion = await readSqliteSchemaVersion(connection);
    if (sqliteSchemaVersion === undefined) return;
    const fingerprint = computePluginSelectionFingerprint(plugins, options.coreSchemaVersion);
    const serialized: Record<string, Extract<PluginSchemaStatus, {kind: 'ready'}>> = {};
    for (const plugin of plugins) {
      const status = statuses.get(plugin.pluginId);
      if (status?.kind !== 'ready') return;
      serialized[plugin.pluginId] = status;
    }
    await connection.run(
      `insert into plugin_schema_verification_state
        (id, core_schema_version, sqlite_schema_version, selection_fingerprint, statuses_json, verified_at)
       values (1, ?1, ?2, ?3, ?4, ?5)
       on conflict(id) do update set
         core_schema_version = excluded.core_schema_version,
         sqlite_schema_version = excluded.sqlite_schema_version,
         selection_fingerprint = excluded.selection_fingerprint,
         statuses_json = excluded.statuses_json,
         verified_at = excluded.verified_at`,
      [options.coreSchemaVersion, sqliteSchemaVersion, fingerprint, JSON.stringify(serialized), new Date().toISOString()],
    );
  } catch {
    // Databases opened in synthetic unit tests without Core migration 1 skip caching gracefully.
  }
}

/** Pending migrations of plugins that are not refused for another reason. */
export async function hasPendingPluginMigrations(connection: Connection, plugins: readonly PluginData[]): Promise<boolean> {
  if (plugins.length === 0) return false;
  let adopted: Map<string, string> | undefined;
  for (const plugin of plugins) {
    const applied = await recorded(connection, plugin.pluginId);
    if (migrationSummaries(plugin).some(migration => !applied.has(migration.version))) return true;
    if (plugin.adopts.length > 0) {
      adopted ??= await adoptions(connection);
      if (plugin.adopts.some(table => adopted!.get(table) !== plugin.pluginId)) return true;
    }
  }
  return false;
}
function refuse(code: string, message: string, plugin: PluginData, details: Record<string, string | number> = {}): PluginSchemaStatus {
  return {kind: 'refused', error: new PluginDataError(code, message, 'notStarted', {pluginId: plugin.pluginId, packageKey: plugin.packageKey, ...details})};
}

interface MigrationSchemaCache {
  schema?: {readonly tables: readonly string[]; readonly ftsTables: readonly string[]; readonly triggers: readonly SchemaRow[]; readonly views: readonly SchemaRow[]} | undefined;
  adoptions?: Map<string, string> | undefined;
  allForeignKeys?: Map<string, readonly {readonly target: string; readonly to: string | null}[]> | undefined;
  allPrimaryKeys?: Map<string, readonly string[]> | undefined;
  foreignKeyDetails: Map<string, readonly {readonly target: string; readonly to: string | null}[]>;
  primaryKeys: Map<string, readonly string[]>;
  sqlTokens: Map<string, ReadonlySet<string>>;
}
function createSchemaCache(): MigrationSchemaCache {
  return {foreignKeyDetails: new Map(), primaryKeys: new Map(), sqlTokens: new Map()};
}
function invalidateSchemaCache(cache: MigrationSchemaCache): void {
  cache.schema = undefined; cache.adoptions = undefined; cache.allForeignKeys = undefined; cache.allPrimaryKeys = undefined;
  cache.foreignKeyDetails.clear(); cache.primaryKeys.clear(); cache.sqlTokens.clear();
}
async function cachedAdoptions(connection: Connection, cache?: MigrationSchemaCache): Promise<Map<string, string>> {
  if (cache === undefined) return adoptions(connection);
  return cache.adoptions ??= await adoptions(connection);
}
async function cachedSchema(connection: Connection, cache?: MigrationSchemaCache) {
  if (cache === undefined) return schema(connection);
  return cache.schema ??= await schema(connection);
}
async function loadAllForeignKeys(connection: Connection): Promise<Map<string, readonly {readonly target: string; readonly to: string | null}[]>> {
  const rows = await connection.all(
    `select m.name as source_table, fk."table" as target, fk."to" as "to"
      from sqlite_master m
      join pragma_foreign_key_list(m.name) fk
      where m.type = 'table' and m.name not like 'sqlite\\_%' escape '\\'`,
  );
  const grouped = new Map<string, {readonly target: string; readonly to: string | null}[]>();
  for (const row of rows) {
    const source = String(row.source_table);
    const entry = {target: String(row.target), to: row.to === null || row.to === undefined ? null : String(row.to)};
    const list = grouped.get(source);
    if (list === undefined) grouped.set(source, [entry]); else list.push(entry);
  }
  return grouped;
}
async function loadAllPrimaryKeys(connection: Connection): Promise<Map<string, readonly string[]>> {
  const rows = await connection.all(
    `select m.name as table_name, ti.name as col_name
      from sqlite_master m
      join pragma_table_info(m.name) ti
      where m.type = 'table' and m.name not like 'sqlite\\_%' escape '\\' and ti.pk > 0
      order by m.name, ti.pk`,
  );
  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const table = String(row.table_name);
    const col = String(row.col_name);
    const list = grouped.get(table);
    if (list === undefined) grouped.set(table, [col]); else list.push(col);
  }
  return grouped;
}
async function cachedForeignKeyDetails(connection: Connection, table: string, cache?: MigrationSchemaCache): Promise<readonly {readonly target: string; readonly to: string | null}[]> {
  if (cache !== undefined) {
    if (cache.allForeignKeys === undefined) {
      try {cache.allForeignKeys = await loadAllForeignKeys(connection);} catch {cache.allForeignKeys = undefined;}
    }
    if (cache.allForeignKeys !== undefined) return cache.allForeignKeys.get(table) ?? [];
    const existing = cache.foreignKeyDetails.get(table);
    if (existing !== undefined) return existing;
  }
  const rows = (await connection.all('select "table" as target, "to" as "to" from pragma_foreign_key_list(?1)', table))
    .map(row => ({target: String(row.target), to: row.to === null || row.to === undefined ? null : String(row.to)}));
  cache?.foreignKeyDetails.set(table, rows);
  return rows;
}
async function cachedPrimaryKeys(connection: Connection, table: string, cache?: MigrationSchemaCache): Promise<readonly string[]> {
  if (cache !== undefined) {
    if (cache.allPrimaryKeys === undefined) {
      try {cache.allPrimaryKeys = await loadAllPrimaryKeys(connection);} catch {cache.allPrimaryKeys = undefined;}
    }
    if (cache.allPrimaryKeys !== undefined) return cache.allPrimaryKeys.get(table) ?? [];
    const existing = cache.primaryKeys.get(table);
    if (existing !== undefined) return existing;
  }
  const cols = (await connection.all('select name from pragma_table_info(?1) where pk > 0 order by pk', table)).map(row => String(row.name));
  cache?.primaryKeys.set(table, cols);
  return cols;
}

/** Runs each plugin's pending migrations in version order, one transaction
 * each, under the plugin's authorization. Recorded migrations must keep their
 * bytes, and a database newer than the package refuses the package. */
export async function migratePluginData(connection: Connection, plugins: readonly PluginData[]): Promise<ReadonlyMap<string, PluginSchemaStatus>> {
  const statuses = new Map<string, PluginSchemaStatus>();
  const prefixes = new Map<string, number>();
  for (const plugin of plugins) prefixes.set(plugin.prefix, (prefixes.get(plugin.prefix) ?? 0) + 1);
  const cache = createSchemaCache();
  // A table two selected plugins both want is granted to neither, whatever
  // their order.
  const claims = new Map<string, number>(), recordedAdoptions = plugins.some(plugin => plugin.adopts.length > 0) ? await cachedAdoptions(connection, cache) : new Map<string, string>();
  for (const plugin of plugins) for (const table of plugin.adopts) if (!recordedAdoptions.has(table)) claims.set(table, (claims.get(table) ?? 0) + 1);
  // The same holds for a trigger or view two of them claim.
  const claimed = (name: keyof Pick<PluginData, 'triggers' | 'views'>): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const plugin of plugins) for (const object of plugin[name]) counts.set(object, (counts.get(object) ?? 0) + 1);
    return counts;
  };
  const triggerClaims = claimed('triggers'), viewClaims = claimed('views');
  for (const plugin of plugins) {
    const contested = plugin.adopts.find(table => (claims.get(table) ?? 0) > 1), trigger = plugin.triggers.find(name => (triggerClaims.get(name) ?? 0) > 1),
      view = plugin.views.find(name => (viewClaims.get(name) ?? 0) > 1);
    statuses.set(plugin.pluginId, contested !== undefined
      ? refuse('plugin_data_adoption_conflict', '两个插件都要接管同一张表，均未启用数据。', plugin, {table: contested})
      : trigger !== undefined ? refuse('plugin_data_adoption_conflict', '两个插件都要拥有同一个触发器，均未启用数据。', plugin, {trigger})
      : view !== undefined ? refuse('plugin_data_adoption_conflict', '两个插件都要拥有同一个视图，均未启用数据。', plugin, {view})
      : await migrateOne(connection, plugin, (prefixes.get(plugin.prefix) ?? 0) > 1, plugins, cache));
  }
  return statuses;
}
async function migrateOne(connection: Connection, plugin: PluginData, sharedPrefix: boolean, plugins: readonly PluginData[], cache: MigrationSchemaCache): Promise<PluginSchemaStatus> {
  if (sharedPrefix) return refuse('plugin_data_prefix_conflict', '两个插件的表名前缀相同，均未启用数据。', plugin, {prefix: plugin.prefix});
  const summaries = migrationSummaries(plugin);
  const applied = await recorded(connection, plugin.pluginId), latest = summaries.at(-1)?.version ?? 0;
  const newest = Math.max(0, ...applied.keys());
  if (newest > latest) return refuse('plugin_data_schema_newer', '数据库中的插件数据比此插件包新，请安装更新的版本。', plugin, {databaseVersion: newest, packageVersion: latest});
  for (const migration of summaries) {
    const sha256 = applied.get(migration.version);
    if (sha256 !== undefined && sha256 !== migration.sha256)
      return refuse('plugin_data_migration_changed', '插件包中已执行过的迁移内容被修改。', plugin, {version: migration.version});
  }
  let granted: GrantedObjects;
  try {granted = await adopt(connection, plugin, plugins, cache);}
  catch (cause) {
    if (cause instanceof PluginDataError) return {kind: 'refused', error: cause};
    throw cause;
  }
  const pendingVersions = summaries.filter(migration => !applied.has(migration.version));
  if (pendingVersions.length === 0) {
    return {kind: 'ready', version: latest, ...granted};
  }
  if (connection.pluginPolicy === undefined) return refuse('plugin_data_policy_unavailable', '当前数据库连接不能限制插件语句。', plugin);
  const loadedMigrations = await plugin.ensureMigrations?.() ?? plugin.migrations;
  const pending = loadedMigrations.filter(migration => !applied.has(migration.version));
  for (const migration of pending) {
    try {await applyOne(connection, plugin, granted.objects, migration.version, migration.sql, migration.sha256); invalidateSchemaCache(cache);}
    catch (cause) {
      invalidateSchemaCache(cache);
      if (cause instanceof PluginDataError) {
        // The DDL ran and was rolled back; what failed is the plugin's declaration.
        return {kind: 'refused', error: new PluginDataError(cause.code, cause.message, 'rolledBack', cause.details, {cause})};
      }
      const unknown = cause instanceof CommitUnknown;
      return {kind: 'refused', error: new PluginDataError('plugin_data_migration_failed', unknown ? '插件数据迁移的提交结果未确认，下次启动时核对。' : '插件数据迁移失败，已回滚。',
        unknown ? 'unknown' : 'rolledBack',
        {pluginId: plugin.pluginId, packageKey: plugin.packageKey, version: migration.version,
          databaseError: SafeDatabaseError.sql('plugin-migration', unknown ? cause.cause : cause).toJSON()}, {cause})};
    }
  }
  // A migration may have added indexes, triggers or views.
  return {kind: 'ready', version: latest, ...await adoptedObjects(connection, plugin, cache), crossings: granted.crossings};
}
async function applyOne(connection: Connection, plugin: PluginData, objects: readonly string[], version: number, sql: string, sha256: string): Promise<void> {
  try {await projectionRuntimeFor(connection).ensureReady?.();} catch (cause) {
    if (!(cause instanceof Error && cause.message === 'note_catalog_projection_runtime_missing')) throw cause;
  }
  await connection.exec('begin immediate');
  try {
    await connection.pluginPolicy!({prefix: plugin.prefix, mode: 'migration', access: 'write', objects, hostTriggers: [], reads: [], references: []});
    try {await connection.exec(sql);} finally {await connection.pluginPolicy!(null);}
    if (connection.inTransaction === false) throw new Error('plugin_data_migration_left_transaction');
    // A foreign key clause names its target without an authorizer callback,
    // so the plugin's references are checked once its DDL has run.
    await checkForeignKeys(connection, plugin);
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
const lower = (value: string): string => value.toLowerCase();
const SIMPLE_IDENTIFIER = /^[A-Za-z0-9_]+$/u;
const IDENTIFIER_TOKEN = /[A-Za-z0-9_]+/gu;
const mentions = (sql: string, name: string): boolean => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, 'iu').test(sql);
function sqlTokens(sql: string, cache?: Map<string, ReadonlySet<string>>): ReadonlySet<string> {
  const existing = cache?.get(sql);
  if (existing !== undefined) return existing;
  const tokens = new Set<string>();
  for (const match of sql.matchAll(IDENTIFIER_TOKEN)) tokens.add(match[0].toLowerCase());
  cache?.set(sql, tokens);
  return tokens;
}
function sqlMentions(sql: string, name: string, lowerName: string, tokens: ReadonlySet<string>): boolean {
  return SIMPLE_IDENTIFIER.test(name) ? tokens.has(lowerName) : mentions(sql, name);
}
async function schema(connection: Connection): Promise<{readonly tables: readonly string[]; readonly ftsTables: readonly string[]; readonly triggers: readonly SchemaRow[]; readonly views: readonly SchemaRow[]}> {
  const rows = await connection.all("select type, name, tbl_name, coalesce(sql, '') as sql from sqlite_master where name not like 'sqlite\\_%' escape '\\'") as unknown as SchemaRow[];
  const tableRows = rows.filter(row => row.type === 'table');
  const ftsTables = tableRows.filter(row => /^\s*create\s+virtual\s+table\b.*\busing\s+fts5\b/iu.test(row.sql)).map(row => lower(row.name));
  return {tables: tableRows.map(row => row.name), ftsTables, triggers: rows.filter(row => row.type === 'trigger'), views: rows.filter(row => row.type === 'view')};
}
async function foreignKeys(connection: Connection, table: string): Promise<readonly string[]> {
  return (await connection.all('select "table" as target from pragma_foreign_key_list(?1)', table)).map(row => String(row.target));
}
/** A plugin's table may reference another of its tables, or a Core table it
 * declared. It never references the table of another plugin or an undeclared
 * Core table. */
async function checkForeignKeys(connection: Connection, plugin: PluginData, own: (name: string) => boolean = name => name.startsWith(plugin.prefix)): Promise<void> {
  const {tables} = await schema(connection);
  for (const table of tables) {
    if (!own(table)) continue;
    for (const target of await foreignKeys(connection, table)) {
      if (!own(target) && !plugin.foreignKeyTargets.includes(target)) {
        throw new PluginDataError('plugin_data_foreign_key_undeclared', '插件的表引用了未声明的 Core 表。', 'notStarted',
          {pluginId: plugin.pluginId, packageKey: plugin.packageKey, table, target});
      }
    }
  }
}
/** The parent key columns of Core tables that the plugin's tables reference.
 * A reference without columns names the parent's primary key. */
async function references(connection: Connection, tables: readonly string[], own: (name: string) => boolean, plugin: PluginData, cache?: MigrationSchemaCache): Promise<readonly (readonly [string, string])[]> {
  const result = new Set<string>();
  for (const table of tables) {
    if (!own(table)) continue;
    for (const key of await cachedForeignKeyDetails(connection, table, cache)) {
      const target = key.target;
      if (own(target) || !plugin.foreignKeyTargets.includes(target)) continue;
      const columns = key.to === null ? await cachedPrimaryKeys(connection, target, cache) : [key.to];
      for (const column of columns) result.add(`${target}\0${column}`);
    }
  }
  return [...result].sort().map(pair => pair.split('\0') as [string, string]);
}
/** The plugin's tables with their indexes, the triggers it declared and its
 * views. A trigger on an adopted table that the plugin did not declare is
 * Core's; any Core view it reads or Core trigger on a Core table it modifies
 * executes as part of Core's own trigger cascade without granting the plugin
 * direct access to those Core objects. */
async function adoptedObjects(connection: Connection, plugin: PluginData, cache?: MigrationSchemaCache): Promise<GrantedObjects> {
  const rows = await connection.all(`select type, name, tbl_name from sqlite_master where name not like 'sqlite\\_%' escape '\\'
    and tbl_name in (select table_name from plugin_data_adoptions where plugin_id = ?1)`, plugin.pluginId);
  const declared = new Set(plugin.triggers), objects = new Set<string>(plugin.views.map(lower)), hostTriggers = new Set<string>();
  for (const row of rows) {
    const name = lower(String(row.name));
    if (row.type === 'trigger') {if (declared.has(name)) objects.add(name); else hostTriggers.add(name);}
    else objects.add(name);
  }
  const own = (name: string): boolean => name.startsWith(plugin.prefix) || objects.has(name);
  const all = await cachedSchema(connection, cache);
  // SQLite reports the name of a common table expression where it otherwise
  // names the trigger or view whose SQL runs, so Core's expressions need the
  // same trust as the object that contains them. A plugin statement cannot
  // define an expression under one of these names: the connection refuses it.
  const hostCtes = new Set<string>();
  const hostFtsShadows = new Set<string>();
  const adoptedTables = new Set((await cachedAdoptions(connection, cache)).keys());
  const coreTable = (name: string): boolean => !own(name) && !adoptedTables.has(name) && !name.includes('__');
  const coreFtsTables = new Set(all.ftsTables.filter(coreTable));
  const triggersByName = new Map(all.triggers.map(item => [lower(item.name), item]));
  const viewsByName = new Map(all.views.map(item => [lower(item.name), item]));
  const coreTriggersByTable = new Map<string, readonly SchemaRow[]>();
  for (const item of all.triggers) {
    const table = lower(item.tbl_name);
    if (!coreTable(table)) continue;
    coreTriggersByTable.set(table, [...(coreTriggersByTable.get(table) ?? []), item]);
  }
  const writeTarget = /(?:insert\s+(?:or\s+[a-z]+\s+)?into|update\s+(?:or\s+[a-z]+\s+)?|delete\s+from)\s+(?:main\.)?"?([a-z][a-z0-9_]*)"?/giu;
  const fromTarget = /(?:from|join)\s+(?:main\.)?"?([a-z][a-z0-9_]*)"?/giu;
  const pluginSql = [...all.triggers, ...all.views].filter(item => own(lower(item.name))).map(item => item.sql).join('\n');
  const pluginSqlTokens = sqlTokens(pluginSql);
  const hostCte = (sql: string): void => {
    for (const cteName of cteNames(sql) ?? []) {
      if (!own(cteName) && !hostTriggers.has(cteName) && !sqlMentions(pluginSql, cteName, lower(cteName), pluginSqlTokens)) hostCtes.add(cteName);
    }
  };
  const queue = [...hostTriggers];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const trigger = triggersByName.get(current);
    const sql = trigger?.sql ?? viewsByName.get(current)?.sql ?? '';
    if (sql === '') continue;
    hostCte(sql);
    for (const match of sql.matchAll(fromTarget)) {
      const viewName = lower(match[1]!);
      if (viewsByName.has(viewName) && !own(viewName) && !viewName.includes('__') && !hostTriggers.has(viewName)) {
        hostTriggers.add(viewName); queue.push(viewName);
      }
    }
    if (trigger === undefined) continue;
    for (const match of sql.matchAll(writeTarget)) {
      const target = lower(match[1]!);
      if (coreFtsTables.has(target)) {
        for (const suffix of ['_data', '_idx', '_docsize', '_config', '_content']) {
          hostFtsShadows.add(`${target}${suffix}`);
        }
      }
      const list = coreTriggersByTable.get(target);
      if (list === undefined) continue;
      for (const cascaded of list) {
        const triggerName = lower(cascaded.name);
        if (!hostTriggers.has(triggerName)) {hostTriggers.add(triggerName); queue.push(triggerName);}
      }
    }
  }
  // The Core views the plugin declares are read the same way.
  for (const view of plugin.reads) hostCte(viewsByName.get(lower(view))?.sql ?? '');
  const tables = all.tables.map(lower);
  return {
    objects: [...objects].sort(),
    hostTriggers: [...hostTriggers].sort(),
    ...(hostCtes.size === 0 ? {} : {hostCtes: [...hostCtes].sort()}),
    ...(hostFtsShadows.size === 0 ? {} : {hostFtsShadows: [...hostFtsShadows].sort()}),
    references: await references(connection, tables, own, plugin, cache),
    crossings: [],
  };
}
async function recordedCrossings(connection: Connection, pluginId: string): Promise<PluginCrossing[]> {
  const rows = await connection.all('select kind, object_name, table_name from plugin_data_crossings where plugin_id = ?1 order by kind, object_name, table_name', pluginId);
  return rows.map(row => ({kind: row.kind === 'trigger' ? 'trigger' as const : 'view' as const, name: String(row.object_name), table: String(row.table_name)}));
}

/** Grants the declared tables when they exist, belong to no other plugin and
 * connect to nothing outside the plugin, except by the foreign keys it
 * declared. Checks what the plugin declared about triggers, views and reads
 * on every start. A Core trigger or view that reaches a taken-over table may
 * remain: it is recorded when the table is first taken over, nothing may be
 * added later, and Core migrations remove the records. Returns what the
 * plugin may act on. */
async function adopt(connection: Connection, plugin: PluginData, plugins: readonly PluginData[], cache: MigrationSchemaCache): Promise<GrantedObjects> {
  const recordedAdoptions = await cachedAdoptions(connection, cache), wanted = plugin.adopts.filter(table => recordedAdoptions.get(table) !== plugin.pluginId);
  const others = plugins.filter(item => item.pluginId !== plugin.pluginId);
  // A table or view of another plugin, selected now or recorded earlier, is not Core's.
  const foreignTable = (name: string): boolean => recordedAdoptions.has(name) || others.some(item => item.adopts.includes(name) || name.startsWith(item.prefix));
  const foreignView = (name: string): boolean => others.some(item => item.views.includes(name) || name.startsWith(item.prefix));
  const fail = (code: string, message: string, table: string, details: Record<string, string> = {}): never => {
    throw new PluginDataError(code, message, 'notStarted', {pluginId: plugin.pluginId, packageKey: plugin.packageKey, table, ...details});
  };
  for (const table of wanted) {
    const owner = recordedAdoptions.get(table);
    if (owner !== undefined) fail('plugin_data_adoption_conflict', '这张表已由另一个插件接管。', table);
  }
  const mine = new Set<string>([...plugin.adopts, ...[...recordedAdoptions].filter(([, owner]) => owner === plugin.pluginId).map(([table]) => table)]);
  const own = (name: string): boolean => name.startsWith(plugin.prefix) || mine.has(name);
  const {tables, triggers, views} = await cachedSchema(connection, cache);
  for (const table of wanted) if (!tables.includes(table)) fail('plugin_data_adoption_missing', '要接管的表不存在。', table);
  for (const target of plugin.foreignKeyTargets) {
    if (!tables.includes(target)) fail('plugin_data_reference_missing', '插件要引用的 Core 表不存在。', target);
    if (mine.has(target) || foreignTable(target)) fail('plugin_data_reference_foreign', '插件要引用的表属于一个插件，不是 Core 表。', target);
  }
  const registered = plugin.adopts.length > 0 ? await recordedCrossings(connection, plugin.pluginId) : [];
  const key = (item: PluginCrossing): string => `${item.kind} ${item.name} ${item.table}`;
  let crossings = registered, fresh: PluginCrossing[] = [], gone: PluginCrossing[] = [];
  if (wanted.length > 0 || plugin.triggers.length > 0 || plugin.views.length > 0 || plugin.reads.length > 0 || registered.length > 0) {
    for (const table of tables) for (const fk of await cachedForeignKeyDetails(connection, table, cache)) {
      const target = fk.target;
      if (own(table) === own(target)) continue;
      if (!own(table)) fail('plugin_data_adoption_coupled', '要接管的表被插件以外的表以外键引用。', table);
      if (!plugin.foreignKeyTargets.includes(target)) fail('plugin_data_adoption_coupled', '要接管的表引用了插件以外的表，但没有声明这个引用。', table);
    }
    const pluginTrigger = (name: string): boolean => name.startsWith(plugin.prefix) || plugin.triggers.includes(name);
    const pluginView = (name: string): boolean => name.startsWith(plugin.prefix) || plugin.views.includes(name);
    const ownTables: readonly (readonly [string, string])[] = tables.filter(own).map(table => [table, lower(table)] as const);
    const nonOwnTables: readonly (readonly [string, string])[] = tables.filter(table => !own(table)).map(table => [table, lower(table)] as const);
    const outside = (sql: string, subject: string, tokens: ReadonlySet<string>): boolean =>
      nonOwnTables.some(([table, lowerTable]) => table !== subject && sqlMentions(sql, table, lowerTable, tokens));
    const current: PluginCrossing[] = [];
    for (const row of triggers) {
      const name = lower(row.name);
      const tokens = sqlTokens(row.sql, cache.sqlTokens);
      if (pluginTrigger(name)) {
        if (!own(row.tbl_name)) fail('plugin_data_adoption_coupled', '插件的触发器不在它拥有的表上。', name);
        if (outside(row.sql, row.tbl_name, tokens)) fail('plugin_data_adoption_coupled', '插件的触发器访问了插件以外的表。', name);
      } else if (!own(row.tbl_name)) for (const [table, lowerTable] of ownTables) if (sqlMentions(row.sql, table, lowerTable, tokens)) current.push({kind: 'trigger', name, table});
    }
    for (const row of views) {
      const name = lower(row.name);
      const tokens = sqlTokens(row.sql, cache.sqlTokens);
      if (pluginView(name)) {
        if (outside(row.sql, row.tbl_name, tokens)) fail('plugin_data_adoption_coupled', '插件的视图读取了插件以外的表。', name);
      } else for (const [table, lowerTable] of ownTables) if (sqlMentions(row.sql, table, lowerTable, tokens)) current.push({kind: 'view', name, table});
    }
    for (const name of plugin.triggers) if (!triggers.some(row => lower(row.name) === name)) fail('plugin_data_trigger_missing', '插件声明的触发器不存在。', name);
    for (const name of plugin.views) if (!views.some(row => lower(row.name) === name)) fail('plugin_data_view_missing', '插件声明的视图不存在。', name);
    for (const name of plugin.reads) {
      if (!views.some(row => lower(row.name) === name)) fail('plugin_data_read_missing', '插件要读取的 Core 视图不存在。', name);
      if (pluginView(name) || foreignView(name)) fail('plugin_data_read_foreign', '插件要读取的视图属于一个插件，不是 Core 视图。', name);
    }
    // Only what exists when a table is first taken over is recorded. Core
    // may not add a reaching trigger or view afterwards.
    const known = new Set(registered.map(key)), present = new Set(current.map(key));
    fresh = current.filter(item => !known.has(key(item)));
    gone = registered.filter(item => !present.has(key(item)));
    for (const item of fresh) if (!wanted.includes(item.table)) fail('plugin_data_adoption_coupled', '接管之后，Core 新增了访问被接管表的触发器或视图。', item.table, {[item.kind]: item.name});
    crossings = current.sort((left, right) => key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0);
  }
  if (wanted.length > 0 || fresh.length > 0 || gone.length > 0) {
    await connection.exec('begin immediate');
    try {
      for (const table of wanted) await connection.run("insert into plugin_data_adoptions (table_name, plugin_id, adopted_at) values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", table, plugin.pluginId);
      for (const item of fresh) await connection.run("insert into plugin_data_crossings (plugin_id, kind, object_name, table_name, recorded_at) values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        plugin.pluginId, item.kind, item.name, item.table);
      for (const item of gone) await connection.run('delete from plugin_data_crossings where plugin_id = ?1 and kind = ?2 and object_name = ?3 and table_name = ?4', plugin.pluginId, item.kind, item.name, item.table);
      await connection.exec('commit');
      invalidateSchemaCache(cache);
    } catch (cause) {if (connection.inTransaction) await connection.exec('rollback'); invalidateSchemaCache(cache); throw cause;}
  }
  return {...await adoptedObjects(connection, plugin, cache), crossings};
}
