// Original literature_nal_query/save.rs, Workbench c54f796. Native validation precedes the original Deferred CAS.
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import {SafeDatabaseError} from '../native/index.mts';
import {QueryFailure, type QueryCause} from './error.mts';
import type {NalQueryResources} from './resources.mts';
import {storedRowDecode, type SavePlan, type Stored} from '@research-assistant/workbench-backend-sdk/nal-query';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {JsonWireError} from '@research-assistant/workbench-backend-sdk/json-wire';

type Result<T> = {ok: true; value: T} | {ok: false; error: QueryFailure};

export async function save(db: DatabaseGuard, resources: NalQueryResources, plan: SavePlan,
  expectedRevision: bigint): Promise<Stored> {
  const result = await guarded(db, connection => run(connection, resources, plan, expectedRevision));
  if (!result.ok) throw result.error;
  return result.value;
}

async function run(connection: Connection, resources: NalQueryResources, plan: SavePlan,
  expectedRevision: bigint): Promise<{value: Result<Stored>; unknown: boolean}> {
  const wasAutocommit = !connection.inTransaction;
  try {await connection.exec('BEGIN DEFERRED');}
  catch (cause) {
    const unknown = wasAutocommit && connection.inTransaction;
    return {value: {ok: false, error: new QueryFailure({kind: 'database', diagnostic: SafeDatabaseError.sql('begin', cause)},
      unknown ? {status: 'unknown', observedRevision: null} : {status: 'notStarted'})}, unknown};
  }
  // Original DropBehavior::Ignore: a logical unwind leaves the transaction for recovery.
  let observedRevision: bigint | null = null;
  let stored: Stored;
  try {
    if (await resources.updateIn(connection, plan, expectedRevision) !== 1n)
      return failed(connection, {kind: 'conflict'}, observedRevision);
    const row = await resources.readRaw(connection);
    observedRevision = row.revision;
    try {stored = storedRowDecode(row);}
    catch (cause) {
      if (!(cause instanceof SerdeError) && !(cause instanceof JsonWireError)) throw cause;
      return failed(connection, {kind: 'invalidStructure'}, observedRevision);
    }
  } catch (cause) {
    if (!isDataCause(cause)) throw cause;
    return failed(connection, cause, observedRevision);
  }
  try {await connection.exec('COMMIT');}
  catch (cause) {
    const error: QueryCause = {kind: 'database', diagnostic: SafeDatabaseError.sql('commit', cause)};
    if (!connection.inTransaction)
      return {value: {ok: false, error: new QueryFailure(error, {status: 'unknown', observedRevision})}, unknown: true};
    return failed(connection, error, observedRevision);
  }
  if (connection.inTransaction)
    return {value: {ok: false, error: new QueryFailure({kind: 'database',
      diagnostic: SafeDatabaseError.invariant('nal_query_transaction_unsettled', 'commit')},
    {status: 'unknown', observedRevision})}, unknown: true};
  return {value: {ok: true, value: stored}, unknown: false};
}

function isDataCause(value: unknown): value is Extract<QueryCause, {kind: 'data'}> {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'data'
    && 'diagnostic' in value && value.diagnostic instanceof PluginDataError;
}

async function failed<T>(connection: Connection, cause: QueryCause,
  observedRevision: bigint | null): Promise<{value: Result<T>; unknown: boolean}> {
  let rollbackError: SafeDatabaseError | null = null;
  try {
    await connection.exec('ROLLBACK');
    if (connection.inTransaction) rollbackError = SafeDatabaseError.invariant('nal_query_transaction_unsettled', 'rollback');
  } catch (cause) {rollbackError = SafeDatabaseError.sql('rollback', cause);}
  const unknown = rollbackError !== null;
  return {value: {ok: false, error: new QueryFailure(cause,
    unknown ? {status: 'unknown', observedRevision} : {status: 'rolledBack'}, rollbackError)}, unknown};
}
