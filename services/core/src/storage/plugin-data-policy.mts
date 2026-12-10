import type {Authorization, AuthorizerContext} from './native-sqlite/types.mts';

/** What SQLite lets a plugin statement do while it is compiled. Core installs
 * this around the plugin's statements and removes it before its own work. */
export interface PluginDataPolicy {
  /** Table, index, trigger and view names the plugin owns start with this. */
  readonly prefix: string;
  /** A migration may change the plugin's schema; an operation may not. */
  readonly mode: 'migration' | 'operation';
  /** A read operation cannot change rows. */
  readonly access: 'read' | 'write';
  /** The plugin's adopted tables with their indexes, and the triggers and
   * views it declared, in lower case. */
  readonly objects: readonly string[];
  /** Triggers on the plugin's tables that are Core's, in lower case. They run
   * while a plugin statement changes their table, and their SQL is Core's. */
  readonly hostTriggers: readonly string[];
  /** Core views the plugin's statements may select from, in lower case. */
  readonly reads: readonly string[];
  /** Parent key columns of Core tables that the plugin's tables reference by
   * foreign key, as lower-case `[table, column]` pairs. SQLite checks a
   * foreign key by reading these columns from inside the plugin's statement,
   * and reports that read like any other; nothing narrower is possible. The
   * plugin can therefore read these key columns of these tables directly. */
  readonly references: readonly (readonly [string, string])[];
  /** Shadow tables of Core FTS5 virtual tables written by Core's host triggers.
   * SQLite's FTS5 runtime updates these shadow tables internally with a null
   * accessor during step; direct plugin statements referencing them are refused
   * before prepare. */
  readonly hostFtsShadows?: readonly string[];
}
const PAIRS = (value: unknown): readonly (readonly [string, string])[] | null => Array.isArray(value) && value.length <= 4096
  && value.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(name => typeof name === 'string' && NAME.test(name)))
  ? value.map(pair => [pair[0] as string, pair[1] as string]) : null;
const NAME = /^[a-z][a-z0-9_]{0,127}$/u;
const names = (value: unknown): readonly string[] | null => Array.isArray(value) && value.length <= 4096
  && value.every(name => typeof name === 'string' && NAME.test(name)) ? [...value as string[]] : null;
export function pluginDataPolicy(value: unknown): PluginDataPolicy {
  if (typeof value !== 'object' || value === null) throw new TypeError('SQLITE_PLUGIN_POLICY_INVALID');
  const {prefix, mode, access} = value as Record<string, unknown>;
  const {objects: objectsValue, hostTriggers: hostTriggersValue, reads: readsValue, references: referencesValue, hostFtsShadows: hostFtsShadowsValue} = value as Record<string, unknown>;
  const objects = names(objectsValue), hostTriggers = names(hostTriggersValue), reads = names(readsValue), references = PAIRS(referencesValue);
  const hostFtsShadows = hostFtsShadowsValue === undefined ? [] : names(hostFtsShadowsValue);
  if (typeof prefix !== 'string' || !/^[a-z][a-z0-9_]*__$/u.test(prefix) || (mode !== 'migration' && mode !== 'operation')
    || (access !== 'read' && access !== 'write') || (mode === 'migration' && access !== 'write')
    || objects === null || hostTriggers === null || reads === null || references === null || hostFtsShadows === null) throw new TypeError('SQLITE_PLUGIN_POLICY_INVALID');
  return {prefix, mode, access, objects, hostTriggers, reads, references, ...(hostFtsShadows.length === 0 ? {} : {hostFtsShadows})};
}

// SQLite authorizer action codes, sqlite3.h.
const CREATE_INDEX = 1, CREATE_TABLE = 2, CREATE_TRIGGER = 7, CREATE_VIEW = 8, DELETE = 9, DROP_INDEX = 10, DROP_TABLE = 11,
  DROP_TRIGGER = 16, DROP_VIEW = 17, INSERT = 18, PRAGMA = 19, READ = 20, SELECT = 21, UPDATE = 23, ALTER_TABLE = 26, REINDEX = 27, CREATE_VTABLE = 29,
  DROP_VTABLE = 30, FUNCTION = 31, RECURSIVE = 33;

/** Denies by default. Statements of a trigger or view are checked as if the
 * plugin wrote them, so the plugin's own triggers and views may act only on
 * its own tables. The SQL of a Core trigger on one of the plugin's tables, and
 * of a Core view the plugin reads, is Core's: it may use any table of the main
 * database. */
function decide(policy: PluginDataPolicy, {code, argument1, argument2, database, accessor}: AuthorizerContext): Authorization {
  const lower = (name: string | null): string | null => name === null ? null : name.toLowerCase();
  const adopted = new Set(policy.objects), hostTriggers = new Set(policy.hostTriggers), reads = new Set(policy.reads);
  const hostFtsShadows = new Set(policy.hostFtsShadows ?? []);
  const referenced = new Set(policy.references.map(([table, column]) => `${table}\0${column}`));
  const own = (name: string | null): boolean => {const value = lower(name); return value !== null && (value.startsWith(policy.prefix) || adopted.has(value));};
  const ftsShadow = (name: string | null): boolean => {const value = lower(name); return value !== null && hostFtsShadows.has(value);};
  const migration = policy.mode === 'migration';
  // SQLite maintains its schema table itself while it runs the plugin's DDL,
  // which is checked on its own.
  const schema = (name: string | null): boolean => migration && (name === 'sqlite_master' || name === 'sqlite_schema');
  const main = database === null || database === 'main';
  // Core's SQL runs inside a trigger Core owns on the plugin's table, or
  // inside a Core view the plugin declared it reads.
  // SQLite names the innermost trigger, view or common table expression whose
  // SQL is being compiled. A name that is neither a registered Core trigger
  // nor a declared Core view is the plugin's own object or a common table
  // expression of its statement: both are the plugin's SQL and get no host
  // privilege. The connection refuses a statement that defines a common table
  // expression under the name of a Core trigger or view it trusts.
  const through = lower(accessor), hostTrigger = through !== null && hostTriggers.has(through), hostView = through !== null && reads.has(through);
  const host = hostTrigger || hostView;
  switch (code) {
    case SELECT: case RECURSIVE: return 'allow';
    // Application functions of Core are not part of the plugin's SQL; Core's
    // own views may call them.
    case FUNCTION: return host || (argument2 !== null && !argument2.toLowerCase().startsWith('ra_')) ? 'allow' : 'deny';
    // A Core view is read through the name of the view itself; its tables are
    // read with the view as accessor. A foreign key parent column is read
    // like any column of its table. SQLite's built-in JSON1 table-valued
    // functions (`json_each`, `json_tree`) read only their bound JSON text.
    case READ: {
      const table = lower(argument1), column = lower(argument2);
      return main && (host || own(table) || schema(table) || ftsShadow(table) || table === 'json_each' || table === 'json_tree'
        || (table !== null && (reads.has(table) || referenced.has(`${table}\0${column}`)))) ? 'allow' : 'deny';
    }
    case INSERT: case UPDATE: case DELETE:
      return policy.access === 'write' && main && (own(argument1) || schema(argument1) || hostTrigger || ftsShadow(argument1)) ? 'allow' : 'deny';
    // AUTOINCREMENT creates SQLite's shared sequence table once.
    case CREATE_TABLE: return migration && main && (own(argument1) || argument1 === 'sqlite_sequence') ? 'allow' : 'deny';
    case DROP_TABLE: case CREATE_VIEW: case DROP_VIEW: case CREATE_VTABLE: case DROP_VTABLE:
      return migration && main && own(argument1) ? 'allow' : 'deny';
    // Unique constraints create indexes named by SQLite after the table.
    case CREATE_INDEX: return migration && main && own(argument2)
      && (own(argument1) || (argument1 ?? '').toLowerCase().startsWith('sqlite_autoindex_' + (argument2 ?? '').toLowerCase() + '_')) ? 'allow' : 'deny';
    case DROP_INDEX: case CREATE_TRIGGER: case DROP_TRIGGER:
      return migration && main && own(argument1) && own(argument2) ? 'allow' : 'deny';
    case REINDEX: return migration && main && own(argument1) ? 'allow' : 'deny';
    // FTS5 reads this counter while it writes; no other pragma is allowed.
    case PRAGMA: return argument1 === 'data_version' && argument2 === null ? 'allow' : 'deny';
    case ALTER_TABLE: return migration && argument1 === 'main' && own(argument2) ? 'allow' : 'deny';
    // Transactions, savepoints, pragmas, attachments, temporary objects,
    // analysis and anything SQLite adds later stay with Core.
    default: return 'deny';
  }
}
export {decide as authorizePluginData};
