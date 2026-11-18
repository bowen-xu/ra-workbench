// Original prepare.rs. Both short read transactions confirm rollback before Native waits.
import type {BootstrapIdentitiesV1, BootstrapProbePreparationV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {Connection} from '../../storage/connection.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {BootstrapFailure, BootstrapProblem} from './outcome.mts';
import {CaptureError} from './error.mts';
import type {BootstrapResources} from './resources.mts';
import type {PreparedBootstrapSource} from './capture.mts';
import type {PreparedBootstrapFacts} from './probes.mts';
type Result<T> = {Ok: T} | {Err: BootstrapProblem};
type Settlement<T> = {value: {Ok: T} | {Err: BootstrapFailure}; unknown: boolean};
export async function captureSource(guard: DatabaseGuard, resources: BootstrapResources): Promise<PreparedBootstrapSource> {
  const result = await guarded(guard, async db => {const beginFailure = await begin<PreparedBootstrapSource>(db); if (beginFailure !== null) return beginFailure; const source = await resources.captureSource(db); return settle(db, {Ok: source}, await rollback(db));}); if ('Err' in result) throw result.Err; return result.Ok;
}
export async function captureFacts(guard: DatabaseGuard, resources: BootstrapResources, previous: PreparedBootstrapSource, probes: BootstrapProbePreparationV1, identities: BootstrapIdentitiesV1): Promise<PreparedBootstrapFacts> {
  const result = await guarded(guard, async db => {const beginFailure = await begin<PreparedBootstrapFacts>(db); if (beginFailure !== null) return beginFailure; let captured: Result<PreparedBootstrapFacts>;
    try {captured = {Ok: await resources.captureProbesIn(db, previous, probes, identities)};} catch (cause) {if (!(cause instanceof CaptureError)) throw cause; captured = {Err: cause.kind === 'shape' ? BootstrapProblem.binding('legacyHeader', cause.diagnostic as string) : BootstrapProblem.capture('legacyHeader', 'network', cause)};}
    return settle(db, captured, await rollback(db));}); if ('Err' in result) throw result.Err; return result.Ok;
}
async function begin<T>(db: Connection): Promise<Settlement<T> | null> {const wasAutocommit = !db.inTransaction; try {await db.exec('BEGIN DEFERRED'); return null;} catch (cause) {const unknown = wasAutocommit && db.inTransaction; return {value: {Err: new BootstrapFailure(databaseProblem('begin', cause), unknown ? {status: 'unknown', observedRevision: null} : {status: 'notStarted'})}, unknown};}}
async function rollback(db: Connection): Promise<{Ok: undefined} | {Err: unknown}> {try {await db.exec('ROLLBACK'); return {Ok: undefined};} catch (cause) {return {Err: cause};}}
function settle<T>(db: Connection, captured: Result<T>, rollback: {Ok: undefined} | {Err: unknown}): Settlement<T> {
  if ('Ok' in rollback && !db.inTransaction) return {value: 'Ok' in captured ? captured : {Err: new BootstrapFailure(captured.Err, {status: 'notStarted'})}, unknown: false};
  const error = 'Err' in rollback ? SafeDatabaseError.sql('rollback', rollback.Err) : SafeDatabaseError.invariant('nal_bootstrap_transaction_unsettled', 'rollback');
  const failure = 'Ok' in captured ? new BootstrapFailure(new BootstrapProblem('legacyHeader', 'network', {kind: 'database', diagnostic: error}), {status: 'unknown', observedRevision: null}) : new BootstrapFailure(captured.Err, {status: 'unknown', observedRevision: null}, error);
  return {value: {Err: failure}, unknown: true};
}
function databaseProblem(phase: string, cause: unknown): BootstrapProblem {return new BootstrapProblem('legacyHeader', 'network', {kind: 'database', diagnostic: SafeDatabaseError.sql(phase, cause)});}
