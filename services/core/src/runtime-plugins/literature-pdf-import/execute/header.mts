// Original PDF execute/header.rs; header and all pending entries share the Deferred transaction.
import {randomUUID} from 'node:crypto';
import type {PreparedPdfImportEntryV1} from '@research-assistant/workbench-backend-sdk/pdf-import';
import type {DatabaseGuard} from '../../../data-interface/database.mts';
import type {Connection} from '../../../storage/connection.mts';
import {run as guarded} from '../../../data-interface/guarded-transaction.mts';
import type {ImportJobsProgress} from '../../literature-import-jobs/failure.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import {text, type PdfStorage} from '../execute.mts';
export async function create(guard: DatabaseGuard, storage: PdfStorage, job: string, entries: readonly PreparedPdfImportEntryV1[], p: ImportJobsProgress): Promise<void> {
  const result = await guarded(guard, async db => {
    let result; try {await run(db, storage, job, entries, p); result = {Ok: undefined} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; if (p.outcome === 'unknown') p.headerCommitted = null; result = {Err: p.bind(cause)} as const;}
    return {value: result, unknown: p.outcome === 'unknown'};
  }); if ('Err' in result) throw result.Err;
}
async function run(db: Connection, storage: PdfStorage, job: string, entries: readonly PreparedPdfImportEntryV1[], p: ImportJobsProgress): Promise<void> {
  const wasAutocommit = !db.inTransaction;
  try {await db.exec('BEGIN DEFERRED');} catch (cause) {if (wasAutocommit && db.inTransaction) p.outcome = 'unknown'; throw p.database('begin', cause);}
  try {
    try {await storage.pdf.writeIn(db, 'create-header', [text(job), {kind: 'integer', value: BigInt(entries.length)}]);} catch (cause) {throw p.data(cause);}
    for (const entry of entries) {const id = randomUUID(); try {await storage.jobs.writeIn(db, 'insert-pending', [text(id), text(job), text(entry.inputLabel), text(entry.rawInput)]);} catch (cause) {throw p.data(cause);}}
  } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw await rollback(db, p, cause);}
  try {await db.exec('COMMIT');} catch (cause) {if (!db.inTransaction) {p.outcome = 'unknown'; throw p.database('commit', cause);} throw await rollback(db, p, p.database('commit', cause));}
  if (db.inTransaction) {p.outcome = 'unknown'; throw p.mismatch();} p.outcome = 'returned';
}
async function rollback(db: Connection, p: ImportJobsProgress, error: NativeHostError): Promise<NativeHostError> {
  let cause: unknown = null; try {await db.exec('ROLLBACK');} catch (failure) {cause = failure;}
  if (cause === null && !db.inTransaction) p.outcome = 'rolledBack'; else {p.outcome = 'unknown'; if (cause !== null) error.saveRollbackError = SafeDatabaseError.sql('rollback', cause);}
  return p.bind(error);
}
