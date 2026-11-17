// Original import_jobs/execute/transaction.rs. Header is one original Deferred transaction.
import {randomUUID} from 'node:crypto';
import type {DatabaseGuard} from '../../../data-interface/database.mts';
import type {Connection} from '../../../storage/connection.mts';
import {run as guarded} from '../../../data-interface/guarded-transaction.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import type {ImportJobsResources} from '../resources.mts';
import type {ImportJobsProgress} from '../failure.mts';
const text = (value: string) => ({kind: 'text' as const, value});
export async function createHeader(guard: DatabaseGuard, resources: ImportJobsResources, jobId: string, sourceKind: string, inputs: readonly (readonly [string, string])[], progress: ImportJobsProgress): Promise<string[]> {
  const result = await guarded(guard, async db => {
    let result; try {result = {Ok: await run(db, resources, jobId, sourceKind, inputs, progress)} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    return {value: result, unknown: progress.outcome === 'unknown'};
  }); if ('Err' in result) throw result.Err; return result.Ok;
}
async function run(db: Connection, resources: ImportJobsResources, jobId: string, sourceKind: string, inputs: readonly (readonly [string, string])[], progress: ImportJobsProgress): Promise<string[]> {
  const wasAutocommit = !db.inTransaction;
  try {await db.exec('BEGIN DEFERRED');} catch (cause) {if (wasAutocommit && db.inTransaction) progress.outcome = 'unknown'; throw progress.database('begin', cause);}
  const resultIds: string[] = [];
  try {
    try {await resources.writeIn(db, 'create-header', [text(jobId), text(sourceKind), {kind: 'integer', value: BigInt(inputs.length)}]);} catch (cause) {throw progress.data(cause);}
    for (const [inputLabel, rawInput] of inputs) {const id = randomUUID(); try {await resources.writeIn(db, 'insert-pending', [text(id), text(jobId), text(inputLabel), text(rawInput)]);} catch (cause) {throw progress.data(cause);} resultIds.push(id);}
  } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw await rollback(db, progress, cause);}
  try {await db.exec('COMMIT');} catch (cause) {if (!db.inTransaction) {progress.outcome = 'unknown'; throw progress.database('commit', cause);} throw await rollback(db, progress, progress.database('commit', cause));}
  if (db.inTransaction) {progress.outcome = 'unknown'; throw progress.mismatch();} progress.outcome = 'returned'; return resultIds;
}
async function rollback(db: Connection, progress: ImportJobsProgress, error: NativeHostError): Promise<NativeHostError> {
  let cause: unknown = null; try {await db.exec('ROLLBACK');} catch (failure) {cause = failure;}
  if (cause === null && !db.inTransaction) progress.outcome = 'rolledBack'; else {progress.outcome = 'unknown'; if (cause !== null) error.saveRollbackError = SafeDatabaseError.sql('rollback', cause);}
  return progress.bind(error);
}
