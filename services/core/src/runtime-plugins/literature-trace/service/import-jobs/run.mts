// Original literature_trace/service/import_jobs/run.rs; accepted SQL is never selected away.
import {traceError} from '../../service-error.mts';
import {isDeepStrictEqual} from 'node:util';
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {CatalogDraftSerde} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {ImportJobsRequestV1, ImportJobsResultV1, PreparedBibtexV1, ImportJobsProjectionInputV1} from '@research-assistant/workbench-backend-sdk/import-jobs';
import {cleanDoi, normalizedDoi} from '../../../../doi.mts';
import {ImportJobsProgress} from '../../../literature-import-jobs/failure.mts';
import * as data from '../../../literature-import-jobs/data.mts';
import {bibtex} from '../../../literature-import-jobs/execute.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {NativeHost} from '../../../native/transport.mts';
import type {LiteratureTraceService} from '../../service.mts';
import {worker, ownerError, type ImportStorage} from '../import-jobs.mts';
export async function runImportJobs(owner: LiteratureTraceService, host: NativeHost, storage: ImportStorage, request: ImportJobsRequestV1): Promise<ImportJobsResultV1> {
  let preparation: PreparedBibtexV1 | null = null;
  if (request.kind === 'bibtex') {
    const inputs = request.drafts.map(draft => {const display = cleanDoi(draft.doi) ?? draft.doi.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''); return {doi: {display, normalized: normalizedDoi(display)}, draft};});
    const result = await importJobsCall(owner, host, {kind: 'prepareBibtex', input: {inputs}});
    if (result.kind !== 'bibtexPreparation') throw host.error('plugin_host_response_mismatch', 'BibTeX准备回复种类不匹配。');
    const outcome = result.outcome;
    if (outcome.status === 'rejected' && request.drafts.length === 0) throw host.error('invalid_input', outcome.message);
    if (outcome.status !== 'ready' || outcome.plan.entries.length !== request.drafts.length || request.drafts.length === 0) throw host.error('plugin_host_response_mismatch', 'BibTeX准备与本次输入不匹配。');
    for (const [index, entry] of outcome.plan.entries.entries()) {
      let raw; try {raw = CatalogDraftSerde.decode(new TextEncoder().encode(entry.rawInput));} catch {throw host.error('plugin_host_response_mismatch', 'BibTeX原始输入未保持。');}
      const original = request.drafts[index]!;
      if (!isDeepStrictEqual(raw, original) || entry.save.kind === 'planned' && entry.save.plan.item.id !== original.id) throw host.error('plugin_host_response_mismatch', 'BibTeX输入或目标身份未保持。');
    }
    preparation = outcome.plan;
  }
  owner.available();
  const [input, progress] = await worker(async (): Promise<readonly [ImportJobsProjectionInputV1, ImportJobsProgress]> => {
    let db; try {db = await storage.database.lock();} catch (cause) {throw ownerError(cause);}
    try {
      try {
        if (preparation !== null) {
          if (storage.save === null) throw traceError('plugin_data_resource_unavailable', 'BibTeX保存资源不可用。');
          return await bibtex(db, storage.resources, storage.save[1], storage.save[0], preparation);
        }
        const progress = new ImportJobsProgress('job-read'); let input: ImportJobsProjectionInputV1;
        if (request.kind === 'get') {progress.jobId = request.id; input = {kind: 'job', expectedId: request.id, rows: await data.job(db.raw, storage.resources, request.id, progress)};}
        else if (request.kind === 'list') input = await data.list(db.raw, storage.resources, progress);
        else if (request.kind === 'cancel') {
          progress.phase = 'cancel'; progress.jobId = request.id; progress.outcome = 'statementFailed'; let affectedRows;
          try {affectedRows = await storage.resources.writeOnConnection(db.raw, 'cancel', [{kind: 'text', value: request.id}]);} catch (cause) {throw progress.data(cause);}
          progress.outcome = 'returned'; input = {kind: 'cancel', affectedRows};
        } else throw progress.mismatch();
        return [input, progress];
      } catch (cause) {if (!(cause instanceof NativeHostError)) db.requireRecovery(); throw cause;}
    } finally {await db.close();}
  }, () => ImportJobsProgress.unknown('execution').bind(host.error('storage_error', '导入数据库任务未结算；结果未知，禁止自动重试。'))).catch(cause => {throw bind(host, cause);});
  let result;
  try {result = await importJobsCall(owner, host, {kind: 'projectImportJobs', input});} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw progress.bind(cause);}
  if (result.kind !== 'importJobsProjection') throw bind(host, progress.mismatch());
  const outcome = result.outcome;
  if (outcome.status === 'success') {
    const value = outcome.result;
    const valid = input.kind === 'job' && value.kind === 'job' ? input.expectedId === value.job.id
      : input.kind === 'jobs' && value.kind === 'jobs' ? input.expectedIds.length === value.jobs.length && input.expectedIds.every((id, index) => id === value.jobs[index]?.id)
      : input.kind === 'cancel' && value.kind === 'done' && input.affectedRows > 0n;
    if (valid) return value; throw bind(host, progress.mismatch());
  }
  if (outcome.status === 'notFound') {
    const missing = input.kind === 'job' ? input.rows.header.rows.length === 0 : input.kind === 'jobs' ? input.rows.some(row => row.header.rows.length === 0) : input.affectedRows === 0n;
    if (missing) throw progress.bind(host.error('not_found', outcome.message));
  }
  throw bind(host, progress.mismatch());
}
async function importJobsCall(owner: LiteratureTraceService, host: NativeHost, input: CatalogInput): Promise<CatalogOutput> {
  try {owner.available();} catch (cause) {throw bind(host, cause);}
  try {return await host.catalogCall(input, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭导入操作。'); throw cause;}
}
function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
