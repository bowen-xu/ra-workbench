// Original literature_pdf_import/execute.rs. Independent SQL stages borrow original owners and never make RPC.
import {randomUUID} from 'node:crypto';
import type {CatalogSaveOutcome} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {PreparedPdfImportEntryV1} from '@research-assistant/workbench-backend-sdk/pdf-import';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {ImportJobRowsV1, ImportJobsProjectionInputV1} from '@research-assistant/workbench-backend-sdk/import-jobs';
import type {AppStore} from '../../storage/app-store.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {AttachmentProgress, AttachmentFailure} from '../literature-attachments/failure.mts';
import {AttachmentResources} from '../literature-attachments/resources.mts';
import {attach as attachPdf} from '../literature-attachments/execute.mts';
import {CatalogResources} from '../literature-catalog/data.mts';
import {SaveResources, SaveFailure, SaveOutcome, persist, probeBegin, type CommittedCatalogRows} from '../literature-catalog/save.mts';
import {ImportJobsProgress} from '../literature-import-jobs/failure.mts';
import {ImportJobsResources} from '../literature-import-jobs/resources.mts';
import * as jobs from '../literature-import-jobs/data.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {PdfImportResources, type ImportRollback} from './resources.mts';
import type {Connection} from '../../storage/connection.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {notifyDeleteListeners} from '../../plugin-data/delete-notifications.mts';
import * as header from './execute/header.mts';
export class PdfStorage {
  constructor(readonly store: AppStore, readonly pdf: PdfImportResources, readonly jobs: ImportJobsResources, readonly reads: CatalogResources, readonly writes: SaveResources, readonly attachments: AttachmentResources,
    /** The owners of rows that refer to an item settle its take-back themselves. */
    readonly rollback: ImportRollback) {}
  clone(): PdfStorage {return new PdfStorage(this.store.clone(), this.pdf.clone(), this.jobs.clone(), this.reads.clone(), this.writes.clone(), this.attachments.clone(), this.rollback);}
}
export interface PendingPdfResult {readonly id: string; readonly rawInput: string}
export type SaveStage = {kind: 'saved'; rows: CommittedCatalogRows} | {kind: 'failed'; message: string};
export function progress(job: string, phase: string): ImportJobsProgress {const p = new ImportJobsProgress(phase); p.jobId = job; p.headerCommitted = true; return p;}
export const text = (value: string): DataValue => ({kind: 'text', value});
const nullable = (value: string | null): DataValue => value === null ? {kind: 'null', value: null} : text(value);
async function withDb<T>(storage: PdfStorage, progress: ImportJobsProgress, work: (db: DatabaseGuard) => Promise<T>): Promise<T> {
  let db; try {db = await storage.store.connection();} catch (cause) {throw progress.bind(new AttachmentProgress('owner').owner(cause).native());}
  try {try {return await work(db);} catch (cause) {if (!(cause instanceof NativeHostError)) db.requireRecovery(); throw cause;}} finally {await db.close();}
}
export function create(storage: PdfStorage, entries: readonly PreparedPdfImportEntryV1[]): Promise<readonly [string, ImportJobRowsV1, ImportJobsProgress]> {
  const p = new ImportJobsProgress('pdf-header'), id = randomUUID(); p.jobId = id;
  return withDb(storage, p.clone(), async db => {await header.create(db, storage, id, entries, p); p.headerCommitted = true; p.phase = 'pdf-header-read'; return [id, await jobs.job(db.raw, storage.jobs, id, p), p] as const;});
}
export function markRunning(storage: PdfStorage, job: string): Promise<void> {
  const p = progress(job, 'pdf-running'); return withDb(storage, p.clone(), async db => {p.outcome = 'statementFailed'; try {await storage.pdf.write(db.raw, 'mark-running', [text(job)]);} catch (cause) {throw p.data(cause);}});
}
export function pending(storage: PdfStorage, job: string): Promise<PendingPdfResult[]> {
  const p = progress(job, 'pdf-pending'); return withDb(storage, p, async db => {
    let rows; try {rows = await storage.pdf.read(db.raw, 'pending', [text(job)], 'all', ['String','String']);} catch (cause) {throw p.data(cause);}
    return rows.rows.map(row => {if (row.length !== 2 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text') throw p.mismatch(); return {id: row[0].value, rawInput: row[1].value};});
  });
}
export function observeCancel(storage: PdfStorage, job: string): Promise<boolean> {
  const p = progress(job, 'pdf-cancel-check'); return withDb(storage, p.clone(), async db => {
    let rows; try {rows = await storage.pdf.read(db.raw, 'cancel-requested', [text(job)], 'firstRequired', ['Bool']);} catch (cause) {throw p.data(cause);}
    const row = rows.rows[0]; if (row?.length !== 1 || row[0]?.kind !== 'integer') throw p.mismatch(); if (row[0].value === 0n) return false;
    p.phase = 'pdf-cancel-pending'; p.outcome = 'statementFailed'; try {await storage.pdf.write(db.raw, 'cancel-pending', [text(job)]);} catch (cause) {throw p.data(cause);}
    p.phase = 'pdf-cancel-job'; try {await storage.pdf.write(db.raw, 'cancel-job', [text(job)]);} catch (cause) {throw p.data(cause);} return true;
  });
}
export function save(storage: PdfStorage, outcome: CatalogSaveOutcome, p: ImportJobsProgress): Promise<SaveStage> {
  return withDb(storage, p.clone(), async db => {
    if (outcome.kind === 'rejected') {try {await probeBegin(db);} catch (cause) {return saveFailure(cause, p);} p.lastSave = SaveOutcome.RolledBack; return {kind: 'failed', message: outcome.reason.kind === 'emptyTitle' ? '标题不能为空' : `不支持的文献类型：${outcome.reason.itemType}`};}
    try {const rows = await persist(db, storage.writes, storage.reads, outcome.plan); p.lastSave = SaveOutcome.Committed(rows.itemId); return {kind: 'saved', rows};} catch (cause) {return saveFailure(cause, p);}
  });
}
function saveFailure(failure: unknown, p: ImportJobsProgress): SaveStage {
  if (!(failure instanceof SaveFailure)) throw failure;
  p.lastSave = structuredClone(failure.outcome); const original = failure.cause.diagnostic.originalSqlFailure;
  if (failure.outcome.status !== 'unknown' && original != null) return {kind: 'failed', message: `文献数据库操作失败：${original.message()}`};
  p.outcome = failure.outcome.status === 'unknown' ? 'unknown' : 'notStarted'; const error = NativeHostError.forProfile(NativeProfile.SourceTrace, 'storage_error', `文献数据库操作失败：${failure}`);
  error.saveOutcome = failure.outcome; error.saveRollbackError = failure.rollbackError; if (failure.cause.kind === 'data') error.dataError = failure.cause.diagnostic; else error.saveDatabaseError = failure.cause.diagnostic; throw p.bind(error);
}
export function attach(storage: PdfStorage, item: string, path: string, p: ImportJobsProgress): Promise<{Ok: string} | {Err: string}> {
  return withDb(storage, p.clone(), async db => {
    try {await attachPdf(db.raw, storage.store, storage.attachments, item, path); return {Ok: item};}
    catch (failure) {
      if (!(failure instanceof AttachmentFailure)) throw failure;
      if (failure.progress.sql === 'unknown') throw p.bind(failure.native());
      const original = failure.data?.originalSqlFailure ?? failure.database?.originalSqlFailure, message = original == null ? failure.message : `文献数据库操作失败：${original.message()}`;
      p.phase = 'pdf-delete-failed-item';
      try {return {Err: await takeBack(db.raw, storage, item, p, message)};}
      catch (cause) {
        if (!(cause instanceof NativeHostError)) throw cause;
        if (p.outcome === 'unknown') {db.requireRecovery(); throw cause;}
        const failed = cause.dataError instanceof PluginDataError ? cause.dataError.originalSqlFailure : null;
        if (failed != null) return {Err: `文献数据库操作失败：${failed.message()}`};
        throw cause;
      }
    }
  });
}
/** Takes back the item of a failed import in one transaction. The item stays
 * while an owner still refers to it; what owners keep only for it goes with it. */
async function takeBack(db: Connection, storage: PdfStorage, item: string, p: ImportJobsProgress, message: string): Promise<string> {
  let kept = false;
  const wasAutocommit = !db.inTransaction;
  try {await db.exec('BEGIN DEFERRED');} catch (cause) {if (wasAutocommit && db.inTransaction) p.outcome = 'unknown'; throw p.database('begin', cause);}
  try {
    let referred; try {referred = await storage.rollback.referred(db, text(item));} catch (cause) {throw p.data(cause);}
    if (referred) kept = true;
    else {
      try {await storage.pdf.writeIn(db, 'delete-failed-item', [text(item)]);} catch (cause) {throw p.data(cause);}
      try {await storage.rollback.forget(db, text(item));} catch (cause) {throw p.data(cause);}
      try {await notifyDeleteListeners(db, 'source.item', item);} catch (cause) {throw p.database('delete-notify', cause);}
    }
  } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw await unwind(db, p, cause);}
  try {await db.exec('COMMIT');} catch (cause) {if (!db.inTransaction) {p.outcome = 'unknown'; throw p.database('commit', cause);} throw await unwind(db, p, p.database('commit', cause));}
  if (db.inTransaction) {p.outcome = 'unknown'; throw p.mismatch();} p.outcome = 'returned';
  return kept ? `${message}；条目仍被其他记录引用，未删除` : message;
}
async function unwind(db: Connection, p: ImportJobsProgress, error: NativeHostError): Promise<NativeHostError> {
  let cause: unknown = null; try {await db.exec('ROLLBACK');} catch (failure) {cause = failure;}
  if (cause === null && !db.inTransaction) p.outcome = 'rolledBack'; else {p.outcome = 'unknown'; if (cause !== null) error.saveRollbackError = SafeDatabaseError.sql('rollback', cause);}
  return p.bind(error);
}
export function record(storage: PdfStorage, result: string, outcome: {Ok: string} | {Err: string}, index: number, p: ImportJobsProgress): Promise<void> {
  const state = 'Ok' in outcome ? 'imported' : 'failed', item = 'Ok' in outcome ? outcome.Ok : null, message = 'Err' in outcome ? outcome.Err : null;
  return withDb(storage, p.clone(), async db => {
    p.phase = 'pdf-result-update'; p.outcome = 'statementFailed';
    try {await storage.jobs.writeOnConnection(db.raw, 'result', [text(result), text(state), nullable(item), nullable(message)]);} catch (cause) {throw p.data(cause);}
    p.outcome = 'returned'; p.completedResultUpdates = BigInt(index) + 1n; p.phase = 'pdf-progress'; p.outcome = 'statementFailed';
    if (p.jobId === null) throw p.mismatch(); try {await storage.pdf.write(db.raw, 'progress', [text(p.jobId)]);} catch (cause) {throw p.data(cause);} p.outcome = 'returned';
  });
}
export function finish(storage: PdfStorage, job: string): Promise<void> {
  const p = progress(job, 'pdf-aggregate'); return withDb(storage, p.clone(), async db => {
    let rows; try {rows = await storage.jobs.read(db.raw, 'counts', [text(job)], 'firstRequired', ['Usize','Usize']);} catch (cause) {throw p.data(cause);}
    const row = rows.rows[0]; if (row?.length !== 2 || row[0]?.kind !== 'integer' || row[1]?.kind !== 'integer') throw p.mismatch();
    const state = row[1].value === 0n ? 'completed' : row[0].value === 0n ? 'failed' : 'completed_with_errors'; p.phase = 'pdf-finish'; p.outcome = 'statementFailed';
    try {await storage.jobs.writeOnConnection(db.raw, 'finish', [text(job), text(state)]);} catch (cause) {throw p.data(cause);}
  });
}
export function fail(storage: PdfStorage, job: string, failure: NativeHostError): Promise<void> {
  const p = progress(job, 'pdf-fail'), original = failure.dataError?.originalSqlFailure ?? failure.saveDatabaseError?.originalSqlFailure, message = original == null ? failure.message : `文献数据库操作失败：${original.message()}`;
  return withDb(storage, p, async db => {
    let first: PluginDataError | null = null, second: PluginDataError | null = null;
    try {await storage.pdf.write(db.raw, 'fail-job', [text(job)]);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; first = cause;}
    try {await storage.pdf.write(db.raw, 'fail-pending', [text(job), text(message)]);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; second = cause;}
    if (first !== null) throw p.data(first); if (second !== null) throw p.data(second);
  });
}
export const headerInput = (id: string, rows: ImportJobRowsV1): ImportJobsProjectionInputV1 => ({kind: 'job', expectedId: id, rows});
