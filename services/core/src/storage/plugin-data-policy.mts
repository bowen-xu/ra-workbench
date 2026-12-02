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
  /** Adopted tables with their indexes and triggers, in lower case. */
  readonly objects: readonly string[];
}
export function pluginDataPolicy(value: unknown): PluginDataPolicy {
  if (typeof value !== 'object' || value === null) throw new TypeError('SQLITE_PLUGIN_POLICY_INVALID');
  const {prefix, mode, access, objects} = value as Record<string, unknown>;
  if (typeof prefix !== 'string' || !/^[a-z][a-z0-9_]*__$/u.test(prefix) || (mode !== 'migration' && mode !== 'operation')
    || (access !== 'read' && access !== 'write') || (mode === 'migration' && access !== 'write')
    || !Array.isArray(objects) || objects.length > 4096 || !objects.every(name => typeof name === 'string' && /^[a-z][a-z0-9_]{0,127}$/u.test(name)))
    throw new TypeError('SQLITE_PLUGIN_POLICY_INVALID');
  return {prefix, mode, access, objects: [...objects] as string[]};
}

// SQLite authorizer action codes, sqlite3.h.
const CREATE_INDEX = 1, CREATE_TABLE = 2, CREATE_TRIGGER = 7, CREATE_VIEW = 8, DELETE = 9, DROP_INDEX = 10, DROP_TABLE = 11,
  DROP_TRIGGER = 16, DROP_VIEW = 17, INSERT = 18, PRAGMA = 19, READ = 20, SELECT = 21, UPDATE = 23, ALTER_TABLE = 26, REINDEX = 27, CREATE_VTABLE = 29,
  DROP_VTABLE = 30, FUNCTION = 31, RECURSIVE = 33;

/** Denies by default. Statements of a trigger or view are checked as if the
 * plugin wrote them, so its own triggers may act only on its own tables. */
export function authorizePluginData(policy: PluginDataPolicy, {code, argument1, argument2, database, accessor}: AuthorizerContext): Authorization {
  const adopted = new Set(policy.objects);
  const own = (name: string | null): boolean => name !== null && (name.toLowerCase().startsWith(policy.prefix) || adopted.has(name.toLowerCase()));
  const migration = policy.mode === 'migration';
  // SQLite maintains its schema table itself while it runs the plugin's DDL,
  // which is checked on its own.
  const schema = (name: string | null): boolean => migration && (name === 'sqlite_master' || name === 'sqlite_schema');
  const main = database === null || database === 'main';
  if (accessor !== null && !own(accessor)) return 'deny';
  switch (code) {
    case SELECT: case RECURSIVE: return 'allow';
    // Application functions of Core are not part of the plugin's SQL.
    case FUNCTION: return argument2 !== null && !argument2.toLowerCase().startsWith('ra_') ? 'allow' : 'deny';
    case READ: return main && (own(argument1) || schema(argument1)) ? 'allow' : 'deny';
    case INSERT: case UPDATE: case DELETE:
      return policy.access === 'write' && main && (own(argument1) || schema(argument1)) ? 'allow' : 'deny';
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
