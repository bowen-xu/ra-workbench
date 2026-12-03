import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/pdf_import.rs. One admitted worker outlives its header waiter.
import {traceError} from '../service-error.mts';
import {RuntimePluginError} from '../../index.mts';
import {isDeepStrictEqual} from 'node:util';
import {PdfImportCandidateSerde, pdfImportRejectionCode, pdfImportRejectionMessage, type PdfImportCandidate} from '@research-assistant/workbench-backend-sdk/pdf-import';
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {ImportedJob} from '@research-assistant/workbench-backend-sdk/import-jobs';
import type {AppStore} from '../../../storage/app-store.mts';
import {AttachmentProgress} from '../../literature-attachments/failure.mts';
import {AttachmentResources} from '../../literature-attachments/resources.mts';
import {CatalogResources} from '../../literature-catalog/data.mts';
import {SaveResources} from '../../literature-catalog/save.mts';
import {ImportJobsProgress} from '../../literature-import-jobs/failure.mts';
import {ImportJobsResources} from '../../literature-import-jobs/resources.mts';
import {PackageImportRollback, PdfImportResources} from '../../literature-pdf-import/resources.mts';
import * as execute from '../../literature-pdf-import/execute.mts';
import {PdfStorage} from '../../literature-pdf-import/execute.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import * as package_ from '../../native/package.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import type {LiteratureTraceService} from '../service.mts';
import {pdfWorker} from './pdf-import/worker.mts';
export function startPdfImport(owner: LiteratureTraceService, store: AppStore, key: string, candidates: readonly PdfImportCandidate[]): Promise<ImportedJob> {
  return new Promise((resolve, reject) => {
    const task = new OwnedTask(async () => {
      const lifetime = await owner.doiOperations.read();
      try {
        let started;
        try {started = await pdfHeader(owner, store, key, candidates);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; reject(cause.package(key)); return;}
        const [job, storage, instance] = started, jobId = job.id; resolve(job);
        if (process.platform !== 'win32') {
          try {await pdfWorker(owner, storage.clone(), key, instance, jobId);}
          catch (cause) {
            if (!(cause instanceof NativeHostError)) throw cause;
            if (cause.importJobs !== null) {
              const progress = Object.assign(new ImportJobsProgress(cause.importJobs.phase), cause.importJobs).clone();
              progress.jobId ??= jobId; progress.headerCommitted = true; cause.importJobs = progress;
            }
            cause.packageKey = key;
            if (unsettled(cause)) throw cause;
            await pdfBlock('pdf-fail', () => execute.fail(storage, jobId, cause)); throw cause;
          }
        }
      } finally {lifetime.release();}
    });
    // Dropping the receiving client cannot cancel this admitted task or its lifetime guard.
    void task.promise.catch(cause => reject(cause instanceof NativeHostError ? cause.package(key) : unknown('pdf-owner').package(key)));
  });
}
async function pdfStorage(owner: LiteratureTraceService, store: AppStore, key: string): Promise<PdfStorage> {
  owner.available(); return pdfBlock('pdf-resources', async () => {
    const selected = await package_.acceptPdfImport(owner.catalog, key);
    try {return new PdfStorage(store, await PdfImportResources.load(owner.catalog, selected), await ImportJobsResources.load(owner.catalog, selected), await CatalogResources.load(owner.catalog, selected), await SaveResources.load(owner.catalog, selected), await AttachmentResources.load(owner.catalog, selected), await PackageImportRollback.load(owner.catalog, selected));}
    catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw traceRuntimeError(cause);}
  });
}
async function pdfHeader(owner: LiteratureTraceService, store: AppStore, key: string, candidates: readonly PdfImportCandidate[]): Promise<readonly [ImportedJob, PdfStorage, string]> {
  const storage = await pdfStorage(owner, store, key);
  if (storage.pdf.packageKey() !== key) throw traceError('plugin_host_response_mismatch', 'PDF导入资源不属于本次包。');
  if (candidates.length !== 0) await pdfBlock('pdf-owner', async () => {let guard; try {guard = await storage.store.connection();} catch (cause) {throw new AttachmentProgress('owner').owner(cause).native();} await guard.close();});
  if (process.platform === 'win32') throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
  const slot = await owner.hostMutex.acquire(); let before: readonly [string, string] | null = null;
  try {
    owner.available(); let result;
    try {
      const host = await owner.ensureHost(key); before = host.requestIdentity();
      const output = await pdfCall(owner, host, {kind: 'preparePdfImportHeader', candidates});
      if (output.kind !== 'pdfImportHeaderPreparation') throw mismatch(host); const outcome = output.outcome; let entries;
      if (outcome.status === 'ready' && candidates.length !== 0 && outcome.entries.length === candidates.length) {
        for (const [index, entry] of outcome.entries.entries()) {
          let raw; try {raw = PdfImportCandidateSerde.decode(new TextEncoder().encode(entry.rawInput));} catch {throw mismatch(host);}
          if (!isDeepStrictEqual(entry.candidate, candidates[index]) || !isDeepStrictEqual(raw, candidates[index])) throw mismatch(host);
        }
        entries = outcome.entries;
      } else if (outcome.status === 'rejected' && candidates.length === 0 && isDeepStrictEqual(outcome.candidates, candidates)) throw host.error(pdfImportRejectionCode(outcome.reason), pdfImportRejectionMessage(outcome.reason));
      else throw mismatch(host);
      const [id, rows, progress] = await pdfBlock('pdf-header', () => execute.create(storage.clone(), entries)).catch(cause => {throw bind(host, cause);});
      let projection; try {projection = await pdfCall(owner, host, {kind: 'projectImportJobs', input: execute.headerInput(id, rows)});} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw progress.bind(cause);}
      if (projection.kind !== 'importJobsProjection' || projection.outcome.status !== 'success' || projection.outcome.result.kind !== 'job' || projection.outcome.result.job.id !== id) throw progress.bind(mismatch(host));
      const identity = host.requestIdentity(); if (identity === null) throw progress.bind(mismatch(host));
      result = {Ok: [projection.outcome.result.job, storage, identity[0]] as const} as const;
    } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {throw clearPrevious(cause, before);}
  } finally {slot.release();}
}
export async function pdfCall(owner: LiteratureTraceService, host: NativeHost, input: CatalogInput): Promise<CatalogOutput> {
  try {owner.available();} catch (cause) {throw bind(host, cause);}
  try {return await host.catalogCall(input, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭PDF导入准备。'); throw cause;}
}
export async function pdfBlock<T>(phase: string, work: () => Promise<T>): Promise<T> {
  const task = new OwnedTask(async () => {try {return {Ok: await work()} as const;} catch (cause) {if (cause instanceof NativeHostError) return {Err: cause} as const; throw cause;}});
  let result; try {result = await task.take();} catch {throw unknown(phase);} if ('Err' in result) throw result.Err; return result.Ok;
}
function unknown(phase: string): NativeHostError {return ImportJobsProgress.unknown(phase).bind(traceError('storage_error', 'PDF导入工作未能结算；结果未知，禁止自动重试。'));}
function unsettled(error: NativeHostError): boolean {return error.saveOutcome?.status === 'unknown' || error.importJobs?.outcome === 'unknown' || error.attachments?.progress.sql === 'unknown';}
export function mismatch(host: NativeHost): NativeHostError {return host.error('plugin_host_response_mismatch', 'PDF导入回复与本次原输入或阶段不匹配。');}
export function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
export function clearPrevious(error: unknown, before: readonly [string, string] | null): NativeHostError {if (!(error instanceof NativeHostError)) throw error; if (before !== null && error.instanceId === before[0] && error.requestId === before[1]) error.requestId = null; return error;}
