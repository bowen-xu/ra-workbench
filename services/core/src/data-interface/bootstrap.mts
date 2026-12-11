import {createHash, randomUUID} from 'node:crypto';
import {readdir, stat} from 'node:fs/promises';
import path from 'node:path';
import {SqliteLog, type SqliteLogOptions} from '@research-assistant/data-runtime/sqlite';
import type {Account} from '@research-assistant/data-runtime';
import type {LogIoCounters} from '@research-assistant/data-runtime';
import type {Connection} from '../storage/connection.mts';
import {DataError} from './error.mts';

/** Original two-phase bootstrap with a SQLite-WAL file replacing only the engine directory. */
export async function logHasFiles(filename: string): Promise<boolean> {
  try {return (await stat(filename)).isFile();} catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
    throw new DataError('Pair', 'cannot inspect log directory', cause);
  }
}
/** Historical upgrade fixtures called the paired journal `.raft`; current
 * TypeScript storage writes the same pair as `.journal.sqlite`. */
async function pairedFilename(filename: string): Promise<string> {
  if (await logHasFiles(filename)) return filename;
  if (filename.endsWith('.raft')) {
    const journal = filename.slice(0, -'.raft'.length) + '.journal.sqlite';
    if (await logHasFiles(journal)) return journal;
  }
  return filename;
}
function epoch(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    || value === '00000000-0000-0000-0000-000000000000') throw new DataError('Pair', 'invalid SQL epoch');
  return value;
}
async function hasLegacyRaftLogDirectory(filename: string): Promise<string | undefined> {
  if (path.basename(filename) !== 'data-log.sqlite') return undefined;
  const legacyDirectory = path.join(path.dirname(filename), 'data-log');
  try {
    if (!(await stat(legacyDirectory)).isDirectory()) return undefined;
    const entries = await readdir(legacyDirectory);
    if (entries.some(name => name.endsWith('.raftlog') || name.endsWith('.rewrite'))) return legacyDirectory;
    return undefined;
  } catch {
    return undefined;
  }
}

async function adoptLegacyRaftLogPair(
  database: Connection,
  filename: string,
  identity: string,
  materialized: bigint,
  extentAccount?: Account,
): Promise<SqliteLog | undefined> {
  const legacyDirectory = await hasLegacyRaftLogDirectory(filename);
  if (legacyDirectory === undefined) return undefined;
  const control = await database.get('select coalesce_text from data_projection_control where singleton=1');
  if (control?.coalesce_text !== 0) throw new DataError('Pair', 'unfinished projection control');
  const entries = (await readdir(legacyDirectory)).sort();
  const snapshotSha256 = createHash('sha256')
    .update(`legacy-raft-log-v1\0${identity}\0${materialized}\0${entries.join('\0')}`)
    .digest('hex');
  const restored = await SqliteLog.restoreMaterializedPrefix(filename, {
    epoch: identity,
    position: materialized,
    sqlDurablePosition: materialized,
    retentionSafePosition: materialized,
    migrationId: randomUUID(),
    snapshotSha256,
  });
  await restored.close();
  return SqliteLog.open(filename, {epoch: identity, ...(extentAccount === undefined ? {} : {extentAccount})});
}

export async function lockExistingPair(database: Connection, filename: string, extentAccount?: Account): Promise<SqliteLog | undefined> {
  const resolvedFilename = await pairedFilename(filename);
  const paired = await database.get("select exists(select 1 from sqlite_master where name='data_runtime_state') as paired");
  if (paired?.paired !== 1) {
    if (await logHasFiles(resolvedFilename)) throw new DataError('Pair', 'orphan log before SQL migration');
    return undefined;
  }
  const row = await database.get('select schema_version,epoch,bootstrap_state,materialized_position from data_runtime_state where singleton=1');
  if (!row) {
    if (await logHasFiles(resolvedFilename)) throw new DataError('Pair', 'log exists without SQL pairing');
    return undefined;
  }
  const identity = epoch(row.epoch);
  if (row.schema_version !== 1) throw new DataError('Pair', 'unsupported SQL pairing schema or epoch');
  if (row.bootstrap_state === 'preparing' && BigInt(String(row.materialized_position)) === 0n) {
    return SqliteLog.open(resolvedFilename, {epoch: identity, initialize: 'preparing', ...(extentAccount === undefined ? {} : {extentAccount})});
  }
  if (row.bootstrap_state === 'ready') {
    if (!await logHasFiles(resolvedFilename)) {
      const adopted = await adoptLegacyRaftLogPair(database, resolvedFilename, identity, BigInt(String(row.materialized_position)), extentAccount);
      if (adopted !== undefined) return adopted;
      throw new DataError('Pair', 'paired database log is missing before migration');
    }
    return SqliteLog.open(resolvedFilename, {epoch: identity, ...(extentAccount === undefined ? {} : {extentAccount})});
  }
  throw new DataError('Pair', 'invalid incomplete pair bootstrap');
}
export async function openPair(database: Connection, filename: string, claimLog: (log: SqliteLog) => void, locked?: SqliteLog,
  options: Pick<SqliteLogOptions, 'connectionFactory' | 'extentAccount' | 'ioCounters'> = {}): Promise<SqliteLog> {
  const row = await database.get('select epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1');
  const resolvedFilename = await pairedFilename(filename), hasLog = await logHasFiles(resolvedFilename);
  let identity: string; let preparing: boolean;
  if (!row) {
    if (hasLog) throw new DataError('Pair', 'log exists without its SQL epoch');
    identity = randomUUID(); preparing = true;
    await database.run("insert into data_runtime_state values(1,1,?1,0,'preparing')", identity);
  } else {
    identity = epoch(row.epoch);
    if (row.bootstrap_state === 'ready' && hasLog) preparing = false;
    else if (row.bootstrap_state === 'preparing' && BigInt(String(row.materialized_position)) === 0n) preparing = true;
    else throw new DataError('Pair', 'missing log or incomplete pair bootstrap');
  }
  let log: SqliteLog;
  if (locked) {
    if ((await locked.head()).epoch !== identity) throw new DataError('Pair', 'startup log epoch changed');
    log = locked;
  } else log = await SqliteLog.open(resolvedFilename, {...options, epoch: identity, ...(preparing ? {initialize: 'preparing' as const} : {})});
  // Publish ownership before any later validation or bootstrap publication can fail.
  claimLog(log);
  if (preparing) {
    if ((await log.head()).position !== 0n) throw new DataError('Pair', 'bootstrap log contains business records');
    await database.run("update data_runtime_state set bootstrap_state='ready' where singleton=1 and epoch=?1", identity);
  }
  if ((await database.get('select coalesce_text from data_projection_control where singleton=1'))?.coalesce_text !== 0) {
    throw new DataError('Pair', 'unfinished projection control');
  }
  return log;
}
/** Test-only observed owner using the same bootstrap and production SQLite log. */
export async function openPairObserved(database: import('../storage/synchronization.mts').AsyncMutex<Connection>, filename: string,
  counters: LogIoCounters): Promise<SqliteLog> {
  return database.run(connection => openPair(connection, filename, () => undefined, undefined, {ioCounters: counters}));
}
