// Original metadata/execute/transaction.rs. Explicit Deferred settlement under the caller's guard.
import type {Connection} from '../../../storage/connection.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import {MetadataFailure, type MetadataProblem} from '../outcome.mts';
import {StepFailure} from '../execute.mts';
export async function run(db: Connection, steps: (tx: Connection) => Promise<void>): Promise<void> {
  const wasAutocommit = !db.inTransaction; try {await db.exec('BEGIN DEFERRED');} catch (cause) {throw new MetadataFailure('begin', {kind: 'database', diagnostic: SafeDatabaseError.sql('begin', cause)}, {state: wasAutocommit && db.inTransaction ? 'unknown' : 'notStarted'});}
  try {await steps(db);} catch (cause) {if (!(cause instanceof StepFailure)) throw cause; throw await failed(db, cause.phase, cause.problem);}
  try {await db.exec('COMMIT');} catch (cause) {const problem: MetadataProblem = {kind: 'database', diagnostic: SafeDatabaseError.sql('commit', cause)}; if (!db.inTransaction) throw new MetadataFailure('commit', problem, {state: 'unknown'}); throw await failed(db, 'commit', problem);}
  if (db.inTransaction) throw new MetadataFailure('commit', {kind: 'owner', diagnostic: 'connection_unsettled'}, {state: 'unknown'});
}
async function failed(db: Connection, phase: string, problem: MetadataProblem): Promise<MetadataFailure> {
  let rollback: SafeDatabaseError | null = null; try {await db.exec('ROLLBACK'); if (db.inTransaction) rollback = SafeDatabaseError.invariant('metadata_transaction_unsettled', 'rollback');} catch (cause) {rollback = SafeDatabaseError.sql('rollback', cause);}
  const failure = new MetadataFailure(phase, problem, {state: rollback === null ? 'rolledBack' : 'unknown'}); failure.rollbackError = rollback; return failure;
}
