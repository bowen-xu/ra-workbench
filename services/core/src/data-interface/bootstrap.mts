import {randomUUID} from 'node:crypto';
import {readdir, stat} from 'node:fs/promises';
import {RaftLog, type RaftLogOptions} from '@research-assistant/data-runtime/raft';
import type {LogIoCounters} from '@research-assistant/data-runtime';
import type {Connection} from '../storage/connection.mts';
import {DataError} from './error.mts';

/** Original two-phase bootstrap paired with the native Rust Raft Engine log directory. */
export async function logHasFiles(directory: string): Promise<boolean> {
  try {
    const info = await stat(directory);
    if (!info.isDirectory()) return true;
    const entries = await readdir(directory);
    return entries.length > 0;
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
    throw new DataError('Pair', 'cannot inspect log directory', cause);
  }
}

function epoch(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    || value === '00000000-0000-0000-0000-000000000000') throw new DataError('Pair', 'invalid SQL epoch');
  return value;
}

export async function lockExistingPair(database: Connection, directory: string): Promise<RaftLog | undefined> {
  const paired = await database.get("select exists(select 1 from sqlite_master where name='data_runtime_state') as paired");
  if (paired?.paired !== 1) {
    if (await logHasFiles(directory)) throw new DataError('Pair', 'orphan log before SQL migration');
    return undefined;
  }
  const row = await database.get('select schema_version,epoch,bootstrap_state,materialized_position from data_runtime_state where singleton=1');
  if (!row) {
    if (await logHasFiles(directory)) throw new DataError('Pair', 'log exists without SQL pairing');
    return undefined;
  }
  const identity = epoch(row.epoch);
  if (row.schema_version !== 1) throw new DataError('Pair', 'unsupported SQL pairing schema or epoch');
  if (row.bootstrap_state === 'preparing' && BigInt(String(row.materialized_position)) === 0n) {
    return RaftLog.open(directory, {epoch: identity, initialize: 'preparing'});
  }
  if (row.bootstrap_state === 'ready') {
    if (!await logHasFiles(directory)) throw new DataError('Pair', 'paired database log is missing before migration');
    return RaftLog.open(directory, {epoch: identity});
  }
  throw new DataError('Pair', 'invalid incomplete pair bootstrap');
}

export async function openPair(database: Connection, directory: string, claimLog: (log: RaftLog) => void, locked?: RaftLog,
  options: Pick<RaftLogOptions, 'ioCounters'> = {}): Promise<RaftLog> {
  const row = await database.get('select epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1');
  const hasLog = await logHasFiles(directory);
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
  let log: RaftLog;
  if (locked) {
    if ((await locked.head()).epoch !== identity) throw new DataError('Pair', 'startup log epoch changed');
    log = locked;
  } else {
    log = await RaftLog.open(directory, {...options, epoch: identity, ...(preparing ? {initialize: 'preparing' as const} : {})});
  }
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

/** Test-only observed owner using the same bootstrap and production Raft Engine log. */
export async function openPairObserved(database: import('../storage/synchronization.mts').AsyncMutex<Connection>, directory: string,
  counters: LogIoCounters): Promise<RaftLog> {
  return database.run(connection => openPair(connection, directory, () => undefined, undefined, {ioCounters: counters}));
}
