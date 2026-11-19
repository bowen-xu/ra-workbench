// Original literature_trace/service/pdf_import/worker.rs. Each finite item stays pinned to the accepted instance.
import {traceError} from '../../service-error.mts';
import {cleanDoi, normalizedDoi} from '../../../../doi.mts';
import * as execute from '../../../literature-pdf-import/execute.mts';
import type {PdfStorage, PendingPdfResult} from '../../../literature-pdf-import/execute.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {NativeHost} from '../../../native/transport.mts';
import type {LiteratureTraceService} from '../../service.mts';
import {pdfBlock, pdfCall, bind, mismatch, clearPrevious} from '../pdf-import.mts';
export async function pdfWorker(owner: LiteratureTraceService, storage: PdfStorage, key: string, instance: string, job: string): Promise<void> {
  await pdfBlock('pdf-running', () => execute.markRunning(storage.clone(), job));
  const pending = await pdfBlock('pdf-pending', () => execute.pending(storage.clone(), job));
  for (const [index, result] of pending.entries()) {
    const slot = await owner.hostMutex.acquire(), before = owner.host?.requestIdentity() ?? null; let continuing: boolean;
    try {
      let outcome;
      try {
        owner.available(); const host = pinned(owner.host, key, instance);
        if (await pdfBlock('pdf-cancel-check', () => execute.observeCancel(storage.clone(), job)).catch(cause => {throw bind(host, cause);})) outcome = {Ok: false} as const;
        else {await pdfItem(owner, host, storage.clone(), job, result, index); outcome = {Ok: true} as const;}
      } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; outcome = {Err: cause} as const;}
      try {continuing = await owner.finishDomain(outcome);} catch (cause) {throw clearPrevious(cause, before);}
    } finally {slot.release();}
    if (!continuing) return;
  }
  await pdfBlock('pdf-finish', () => execute.finish(storage, job));
}
async function pdfItem(owner: LiteratureTraceService, host: NativeHost, storage: PdfStorage, job: string, result: PendingPdfResult, index: number): Promise<void> {
  const progress = execute.progress(job, 'pdf-decode'); progress.resultId = result.id;
  const call = (input: Parameters<typeof pdfCall>[2]) => pdfCall(owner, host, input).catch(cause => {if (!(cause instanceof NativeHostError)) throw cause; throw progress.bind(cause);});
  const decoded = await call({kind: 'decodePdfImportCandidate', rawInput: result.rawInput});
  if (decoded.kind !== 'pdfImportCandidateDecoded') throw progress.bind(mismatch(host));
  if (decoded.outcome.rawInput !== result.rawInput || decoded.outcome.candidate.draft.id !== null) throw progress.bind(mismatch(host));
  const candidate = decoded.outcome.candidate, draft = candidate.draft, display = cleanDoi(draft.doi) ?? draft.doi.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  progress.phase = 'pdf-save-prepare';
  const prepared = await call({kind: 'prepareSave', input: {doi: {display, normalized: normalizedDoi(display)}, draft}});
  if (prepared.kind !== 'savePlan' || prepared.outcome.kind === 'planned' && prepared.outcome.plan.item.id !== null) throw progress.bind(mismatch(host));
  progress.phase = 'pdf-item-save';
  const stage = await pdfBlock('pdf-item-save', () => execute.save(storage.clone(), prepared.outcome, progress)).catch(cause => {throw bind(host, cause);});
  let item: {Ok: string} | {Err: string};
  if (stage.kind === 'failed') item = {Err: stage.message};
  else {
    const id = stage.rows.itemId, missing = !stage.rows.items[0]?.main.rows.length; progress.phase = 'pdf-save-readback';
    const output = await call({kind: 'project', input: {request: {kind: 'get', id}, items: stage.rows.items}});
    if (output.kind === 'projection' && output.outcome.kind === 'success' && output.outcome.items.length === 1 && output.outcome.items[0]?.id === id) {
      progress.phase = 'pdf-attach'; item = await pdfBlock('pdf-attach', () => execute.attach(storage.clone(), id, candidate.path, progress)).catch(cause => {throw bind(host, cause);});
    } else if (output.kind === 'projection' && output.outcome.kind === 'notFound' && missing) item = {Err: '找不到文献或附件'};
    else throw progress.bind(mismatch(host));
  }
  await pdfBlock('pdf-result-update', () => execute.record(storage, result.id, item, index, progress)).catch(cause => {throw bind(host, cause);});
}
function pinned(host: NativeHost | null, key: string, instance: string): NativeHost {
  if (host === null) throw traceError('plugin_host_instance_changed', 'PDF导入原生实例已变化；此任务不会自动重放。');
  if (host.packageKey() !== key || host.isFailed() || host.requestIdentity()?.[0] !== instance) {const error = traceError('plugin_host_instance_changed', 'PDF导入原生实例已变化；此任务不会自动重放。'); error.instanceId = instance; throw error;}
  return host;
}
