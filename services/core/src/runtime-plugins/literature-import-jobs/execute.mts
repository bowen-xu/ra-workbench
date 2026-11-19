// Original literature_import_jobs/execute.rs; one DB guard spans the complete BibTeX batch.
import {randomUUID} from 'node:crypto';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {PreparedBibtexV1, ImportJobsProjectionInputV1} from '@research-assistant/workbench-backend-sdk/import-jobs';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import type {CatalogResources} from '../literature-catalog/data.mts';
import {persist, probeBegin, type SaveResources} from '../literature-catalog/save.mts';
import {SaveFailure, SaveOutcome} from '../literature-catalog/save/error.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import type {ImportJobsResources} from './resources.mts';
import {ImportJobsProgress} from './failure.mts';
import * as data from './data.mts';
import {createHeader} from './execute/transaction.mts';
export {createHeader};
const text = (value: string): DataValue => ({kind: 'text', value}), nullable = (value: string | null): DataValue => value === null ? {kind: 'null', value: null} : text(value);
export async function bibtex(db: DatabaseGuard, jobs: ImportJobsResources, catalog: CatalogResources, writes: SaveResources, plan: PreparedBibtexV1): Promise<readonly [ImportJobsProjectionInputV1, ImportJobsProgress]> {
  const progress = new ImportJobsProgress('header');
  if (jobs.packageKey() !== catalog.packageKey() || jobs.packageKey() !== writes.packageKey()) throw progress.mismatch();
  const jobId = randomUUID(); progress.jobId = jobId;
  const resultIds = await createHeader(db, jobs, jobId, plan.rules.sourceKind, plan.entries.map(entry => [entry.inputLabel, entry.rawInput] as const), progress); progress.headerCommitted = true;
  for (const [index, resultId] of resultIds.entries()) {
    const entry = plan.entries[index]!; progress.phase = 'item-save'; progress.resultId = resultId; progress.outcome = 'notStarted'; let item: {Ok: string} | {Err: string};
    if (entry.save.kind === 'rejected') {
      try {await probeBegin(db); progress.lastSave = SaveOutcome.RolledBack; item = {Err: entry.save.reason.kind === 'emptyTitle' ? plan.rules.emptyTitleMessage : plan.rules.unsupportedTypePrefix + entry.save.reason.itemType};}
      catch (cause) {item = itemFailure(cause, progress, plan.rules.databaseErrorPrefix);}
    } else {
      try {const committed = await persist(db, writes, catalog, entry.save.plan); progress.lastSave = SaveOutcome.Committed(committed.itemId); item = committed.items[0]?.main.rows.length ? {Ok: committed.itemId} : {Err: plan.rules.notFoundMessage};}
      catch (cause) {item = itemFailure(cause, progress, plan.rules.databaseErrorPrefix);}
    }
    const state = 'Ok' in item ? plan.rules.importedState : plan.rules.failedState, itemId = 'Ok' in item ? item.Ok : null, message = 'Err' in item ? item.Err : null;
    progress.phase = 'result-update'; progress.outcome = 'statementFailed';
    try {await jobs.writeOnConnection(db.raw, 'result', [text(resultId), text(state), nullable(itemId), nullable(message)]);} catch (cause) {throw progress.data(cause);}
    progress.outcome = 'returned'; progress.completedResultUpdates = BigInt(index + 1);
  }
  progress.phase = 'aggregate'; progress.resultId = null; let counts;
  try {counts = await jobs.read(db.raw, 'counts', [text(jobId)], 'firstRequired', ['Usize', 'Usize']);} catch (cause) {throw progress.data(cause);}
  const row = counts.rows[0]; if (row?.length !== 2 || row[0]?.kind !== 'integer' || row[1]?.kind !== 'integer') throw progress.mismatch();
  const state = row[1].value === 0n ? plan.rules.finishStates.noFailed : row[0].value === 0n ? plan.rules.finishStates.noImported : plan.rules.finishStates.mixed;
  progress.phase = 'finish-update'; progress.outcome = 'statementFailed';
  try {await jobs.writeOnConnection(db.raw, 'finish', [text(jobId), text(state)]);} catch (cause) {throw progress.data(cause);}
  progress.outcome = 'returned'; progress.phase = 'job-read'; return [{kind: 'job', expectedId: jobId, rows: await data.job(db.raw, jobs, jobId, progress)}, progress];
}
function itemFailure(failure: unknown, progress: ImportJobsProgress, prefix: string): {Err: string} {
  if (!(failure instanceof SaveFailure)) throw failure;
  progress.lastSave = structuredClone(failure.outcome); const original = failure.cause.diagnostic.originalSqlFailure;
  if (failure.outcome.status !== 'unknown' && original != null) return {Err: prefix + original.message()};
  progress.outcome = failure.outcome.status === 'unknown' ? 'unknown' : 'notStarted';
  const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'storage_error', `文献数据库操作失败：${failure}`); error.saveOutcome = failure.outcome; error.saveRollbackError = failure.rollbackError;
  if (failure.cause.kind === 'data') error.dataError = failure.cause.diagnostic; else error.saveDatabaseError = failure.cause.diagnostic; throw progress.bind(error);
}
