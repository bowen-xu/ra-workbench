import {bindResourceTemplate as bindResourceTemplateImpl} from './service/structured-hbs.mts';
import {structuredHbs as structuredHbsImpl} from './service/structured-hbs.mts';
import {reviewResource as reviewResourceImpl} from './service/structured-hbs.mts';
import {restoreResourceHistory as restoreResourceHistoryImpl} from './service/structured-hbs.mts';
import {validateAnalysisAttemptInput as validateAnalysisAttemptInputImpl} from './service/analysis-workflow/attempt.mts';
import {planAnalysisAttempt as planAnalysisAttemptImpl} from './service/analysis-workflow/attempt.mts';
import {startAnalysisAttempt as startAnalysisAttemptImpl} from './service/analysis-workflow/attempt/admission.mts';
import {prepareAnalysisContext as prepareAnalysisContextImpl} from './service/paper-prepare.mts';
import {preparePortraitSources as preparePortraitSourcesImpl} from './service/paper-prepare.mts';
import {createAnalysisWorkflow as createAnalysisWorkflowImpl} from './service/analysis-workflow/creation.mts';
import {readAnalysisHistory as readAnalysisHistoryImpl} from './service/analysis-history.mts';
import {completeAnalysisOverview as completeAnalysisOverviewImpl} from './service/analysis-workflow/attempt/completion.mts';
import {projectDoclingEvidenceRow as projectDoclingEvidenceRowImpl} from './service/analysis-workflow/docling.mts';
import {failAnalysisAttempt as failAnalysisAttemptImpl} from './service/analysis-workflow/failure.mts';
import {paperConfirmationStage as paperConfirmationStageImpl} from './service/paper-confirmation.mts';
import {annotationOwned as annotationOwnedImpl} from './service/nal-annotation.mts';
import {mutationOwned as mutationOwnedImpl} from './service/nal-mutation.mts';
import {duplicateReviewOwned as duplicateReviewOwnedImpl} from './service/duplicate-review.mts';
// Original literature_trace/service.rs. One accepted-operation and Native instance owner.
import type {SnapshotInput, TraceDecision} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {AsyncMutex, AsyncRwLock} from '../../storage/synchronization.mts';
import {ioKind} from '../../agent/process.mts';
import {RuntimePluginError, type RuntimePluginCatalog} from '../index.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {CleanupGuard, type CleanupFence} from '../native/retirement.mts';
import {NativeHost} from '../native/transport.mts';
import * as package_ from '../native/package.mts';
import {deadline, NativeWaitTimeout, OwnedTask} from '../native/owned-task.mts';
import {writeResource as writeResourceImpl} from './service/structured-hbs.mts';
import {TraceResources} from './data.mts';
import {resolveAnalysisTemplate as resolveAnalysisTemplateImpl} from './service/analysis-workflow/template.mts';
import {analysisWorkflowDecision as analysisWorkflowDecisionImpl} from './service/analysis-workflow.mts';
import {attachments as attachmentsImpl} from './service/attachments.mts';
import {applyImportJobs as applyImportJobsImpl} from './service/import-jobs.mts';
import {startPdfImport as startPdfImportImpl} from './service/pdf-import.mts';
import {saveCatalog as saveCatalogImpl} from './service/save.mts';
import {listTrashedCatalog as listTrashedCatalogImpl} from './service/catalog.mts';
import {readNalQueries as readNalQueriesImpl} from './service/nal-query.mts';
import {saveNalQueries as saveNalQueriesImpl} from './service/nal-query.mts';
import {ensureNalAnnotation as ensureNalAnnotationImpl} from './service/nal-annotation.mts';
import {mutateNalNetwork as mutateNalNetworkImpl} from './service/nal-mutation.mts';
import {applyMetadata as applyMetadataImpl} from './service/metadata.mts';
import {applyLiteratureLifecycle as applyLiteratureLifecycleImpl} from './service/lifecycle.mts';
import {referenceRecords as referenceRecordsImpl} from './service/reference-records.mts';
import {semanticIndexRequest as semanticIndexRequestImpl} from './service/semantic-index-runtime.mts';
import {startSemanticIndexJob as startSemanticIndexJobImpl} from './service/semantic-index-runtime.mts';
import {reconcileSemanticIndex as reconcileSemanticIndexImpl} from './service/semantic-index-runtime.mts';
import {previewConceptRetrieval as previewConceptRetrievalImpl} from './service/concept-retrieval.mts';
import {readConceptRetrievalTrace as readConceptRetrievalTraceImpl} from './service/concept-retrieval.mts';
import {catalog as readCatalogImpl} from './service/catalog.mts';
type WithoutOwner<Args extends readonly unknown[]> = Args extends readonly [unknown, ...infer Rest] ? Rest : never;

export interface DecidedTrace {readonly decision: TraceDecision; readonly instanceId: string; readonly requestId: string}
/** Domain-method source files extend this same owner during the common integration pass. */
export class LiteratureTraceService {
  bindResourceTemplate(...args: WithoutOwner<Parameters<typeof bindResourceTemplateImpl>>): ReturnType<typeof bindResourceTemplateImpl> {
    return bindResourceTemplateImpl(this, ...args);
  }
  structuredHbs(...args: WithoutOwner<Parameters<typeof structuredHbsImpl>>): ReturnType<typeof structuredHbsImpl> {
    return structuredHbsImpl(this, ...args);
  }
  reviewResource(...args: WithoutOwner<Parameters<typeof reviewResourceImpl>>): ReturnType<typeof reviewResourceImpl> {
    return reviewResourceImpl(this, ...args);
  }
  restoreResourceHistory(...args: WithoutOwner<Parameters<typeof restoreResourceHistoryImpl>>): ReturnType<typeof restoreResourceHistoryImpl> {
    return restoreResourceHistoryImpl(this, ...args);
  }
  validateAnalysisAttemptInput(...args: WithoutOwner<Parameters<typeof validateAnalysisAttemptInputImpl>>): ReturnType<typeof validateAnalysisAttemptInputImpl> {
    return validateAnalysisAttemptInputImpl(this, ...args);
  }
  planAnalysisAttempt(...args: WithoutOwner<Parameters<typeof planAnalysisAttemptImpl>>): ReturnType<typeof planAnalysisAttemptImpl> {
    return planAnalysisAttemptImpl(this, ...args);
  }
  startAnalysisAttempt(...args: WithoutOwner<Parameters<typeof startAnalysisAttemptImpl>>): ReturnType<typeof startAnalysisAttemptImpl> {
    return startAnalysisAttemptImpl(this, ...args);
  }
  prepareAnalysisContext(...args: WithoutOwner<Parameters<typeof prepareAnalysisContextImpl>>): ReturnType<typeof prepareAnalysisContextImpl> {
    return prepareAnalysisContextImpl(this, ...args);
  }
  preparePortraitSources(...args: WithoutOwner<Parameters<typeof preparePortraitSourcesImpl>>): ReturnType<typeof preparePortraitSourcesImpl> {
    return preparePortraitSourcesImpl(this, ...args);
  }
  createAnalysisWorkflow(...args: WithoutOwner<Parameters<typeof createAnalysisWorkflowImpl>>): ReturnType<typeof createAnalysisWorkflowImpl> {
    return createAnalysisWorkflowImpl(this, ...args);
  }
  readAnalysisHistory(...args: WithoutOwner<Parameters<typeof readAnalysisHistoryImpl>>): ReturnType<typeof readAnalysisHistoryImpl> {
    return readAnalysisHistoryImpl(this, ...args);
  }
  completeAnalysisOverview(...args: WithoutOwner<Parameters<typeof completeAnalysisOverviewImpl>>): ReturnType<typeof completeAnalysisOverviewImpl> {
    return completeAnalysisOverviewImpl(this, ...args);
  }
  projectDoclingEvidenceRow(...args: WithoutOwner<Parameters<typeof projectDoclingEvidenceRowImpl>>): ReturnType<typeof projectDoclingEvidenceRowImpl> {
    return projectDoclingEvidenceRowImpl(this, ...args);
  }
  failAnalysisAttempt(...args: WithoutOwner<Parameters<typeof failAnalysisAttemptImpl>>): ReturnType<typeof failAnalysisAttemptImpl> {
    return failAnalysisAttemptImpl(this, ...args);
  }
  paperConfirmationStage(...args: WithoutOwner<Parameters<typeof paperConfirmationStageImpl>>): ReturnType<typeof paperConfirmationStageImpl> {
    return paperConfirmationStageImpl(this, ...args);
  }
  annotationOwned(...args: WithoutOwner<Parameters<typeof annotationOwnedImpl>>): ReturnType<typeof annotationOwnedImpl> {
    return annotationOwnedImpl(this, ...args);
  }
  mutationOwned(...args: WithoutOwner<Parameters<typeof mutationOwnedImpl>>): ReturnType<typeof mutationOwnedImpl> {
    return mutationOwnedImpl(this, ...args);
  }
  duplicateReviewOwned(...args: WithoutOwner<Parameters<typeof duplicateReviewOwnedImpl>>): ReturnType<typeof duplicateReviewOwnedImpl> {
    return duplicateReviewOwnedImpl(this, ...args);
  }
  /** Passive original cfg(test) notification immediately before owned host admission. */
  admissionObserved: {notifyOne(): void} | undefined;
  readonly hostMutex = new AsyncMutex(undefined);
  host: NativeHost | null = null;
  stopping = false;
  readonly stopped = new AbortController();
  readonly cleanupFailed: CleanupFence = {value: false};
  readonly doiOperations = new AsyncRwLock();
  constructor(readonly catalog: RuntimePluginCatalog) {}
  // Rust allows the catalog field and method to share a name; Node uses an explicit read entry.
  readCatalog(...args: WithoutOwner<Parameters<typeof readCatalogImpl>>): ReturnType<typeof readCatalogImpl> {
    return readCatalogImpl(this, ...args);
  }
  saveCatalog(...args: WithoutOwner<Parameters<typeof saveCatalogImpl>>): ReturnType<typeof saveCatalogImpl> {
    return saveCatalogImpl(this, ...args);
  }
  listTrashedCatalog(...args: WithoutOwner<Parameters<typeof listTrashedCatalogImpl>>): ReturnType<typeof listTrashedCatalogImpl> {
    return listTrashedCatalogImpl(this, ...args);
  }
  readNalQueries(...args: WithoutOwner<Parameters<typeof readNalQueriesImpl>>): ReturnType<typeof readNalQueriesImpl> {
    return readNalQueriesImpl(this, ...args);
  }
  saveNalQueries(...args: WithoutOwner<Parameters<typeof saveNalQueriesImpl>>): ReturnType<typeof saveNalQueriesImpl> {
    return saveNalQueriesImpl(this, ...args);
  }
  ensureNalAnnotation(...args: WithoutOwner<Parameters<typeof ensureNalAnnotationImpl>>): ReturnType<typeof ensureNalAnnotationImpl> {
    return ensureNalAnnotationImpl(this, ...args);
  }
  mutateNalNetwork(...args: WithoutOwner<Parameters<typeof mutateNalNetworkImpl>>): ReturnType<typeof mutateNalNetworkImpl> {
    return mutateNalNetworkImpl(this, ...args);
  }
  applyMetadata(...args: WithoutOwner<Parameters<typeof applyMetadataImpl>>): ReturnType<typeof applyMetadataImpl> {
    return applyMetadataImpl(this, ...args);
  }
  applyLiteratureLifecycle(...args: WithoutOwner<Parameters<typeof applyLiteratureLifecycleImpl>>): ReturnType<typeof applyLiteratureLifecycleImpl> {
    return applyLiteratureLifecycleImpl(this, ...args);
  }
  referenceRecords(...args: WithoutOwner<Parameters<typeof referenceRecordsImpl>>): ReturnType<typeof referenceRecordsImpl> {
    return referenceRecordsImpl(this, ...args);
  }
  semanticIndexRequest(...args: WithoutOwner<Parameters<typeof semanticIndexRequestImpl>>): ReturnType<typeof semanticIndexRequestImpl> {
    return semanticIndexRequestImpl(this, ...args);
  }
  startSemanticIndexJob(...args: WithoutOwner<Parameters<typeof startSemanticIndexJobImpl>>): ReturnType<typeof startSemanticIndexJobImpl> {
    return startSemanticIndexJobImpl(this, ...args);
  }
  reconcileSemanticIndex(...args: WithoutOwner<Parameters<typeof reconcileSemanticIndexImpl>>): ReturnType<typeof reconcileSemanticIndexImpl> {
    return reconcileSemanticIndexImpl(this, ...args);
  }
  previewConceptRetrieval(...args: WithoutOwner<Parameters<typeof previewConceptRetrievalImpl>>): ReturnType<typeof previewConceptRetrievalImpl> {
    return previewConceptRetrievalImpl(this, ...args);
  }
  readConceptRetrievalTrace(...args: WithoutOwner<Parameters<typeof readConceptRetrievalTraceImpl>>): ReturnType<typeof readConceptRetrievalTraceImpl> {
    return readConceptRetrievalTraceImpl(this, ...args);
  }
  resolveAnalysisTemplate(...args: WithoutOwner<Parameters<typeof resolveAnalysisTemplateImpl>>): ReturnType<typeof resolveAnalysisTemplateImpl> {
    return resolveAnalysisTemplateImpl(this, ...args);
  }
  analysisWorkflowDecision(...args: WithoutOwner<Parameters<typeof analysisWorkflowDecisionImpl>>): ReturnType<typeof analysisWorkflowDecisionImpl> {
    return analysisWorkflowDecisionImpl(this, ...args);
  }
  attachments(...args: WithoutOwner<Parameters<typeof attachmentsImpl>>): ReturnType<typeof attachmentsImpl> {
    return attachmentsImpl(this, ...args);
  }
  applyImportJobs(...args: WithoutOwner<Parameters<typeof applyImportJobsImpl>>): ReturnType<typeof applyImportJobsImpl> {
    return applyImportJobsImpl(this, ...args);
  }
  startPdfImport(...args: WithoutOwner<Parameters<typeof startPdfImportImpl>>): ReturnType<typeof startPdfImportImpl> {
    return startPdfImportImpl(this, ...args);
  }
  static error(code: string, message: string): NativeHostError {return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message);}
  available(): void {
    if (this.cleanupFailed.value) throw LiteratureTraceService.error('plugin_host_cleanup_blocked', '旧原生实例或输入未确认收尾；请重启应用后再试。');
    if (this.stopping) throw LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭原生插件。');
  }
  async accept(packageKey: string): Promise<TraceResources> {
    try {this.available();} catch (cause) {throw (cause as NativeHostError).package(packageKey);}
    const task = new OwnedTask(async () => {
      const selected = await package_.accept(this.catalog, packageKey, NativeProfile.NoteTraceDecision);
      try {return await TraceResources.load(this.catalog, selected);} catch (cause) {if (cause instanceof RuntimePluginError) throw LiteratureTraceService.error(cause.code, cause.message).package(packageKey); throw cause;}
    });
    try {return await task.take();} catch (cause) {if (cause instanceof NativeHostError) throw cause; throw LiteratureTraceService.error('plugin_host_accept_failed', '原生插件包核对任务未完成。').package(packageKey);}
  }
  async decide(packageKey: string, input: SnapshotInput, caller?: AbortSignal): Promise<DecidedTrace> {
    try {this.available();} catch (cause) {throw (cause as NativeHostError).package(packageKey);}
    caller?.throwIfAborted();
    if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供原生插件进程拥有者。').package(packageKey);
    const signal = caller === undefined ? this.stopped.signal : AbortSignal.any([this.stopped.signal, caller]);
    const lock = this.hostMutex.tryAcquire();
    if (lock === null) throw LiteratureTraceService.error('plugin_host_busy', '文献原生实例已有在途请求。').package(packageKey);
    try {
      this.available();
      try {return await this.decideInner(packageKey, input, signal);}
      catch (cause) {
        // Rust Future drop bypassed this service's error/retirement branch.
        // Exchange still joins input cleanup and poisons the same host; only
        // explicit continuation or shutdown may retire that retained instance.
        if (caller?.aborted && !this.stopped.signal.aborted) throw cause;
        const error = this.stopped.signal.aborted ? LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭原生插件。') : cause;
        if (!(error instanceof NativeHostError)) throw error;
        if (this.host !== null && (this.host.isFailed() || this.stopping)) await this.retire(error);
        throw error.package(packageKey);
      }
    } finally {lock.release();}
  }
  private async decideInner(key: string, input: SnapshotInput, signal: AbortSignal): Promise<DecidedTrace> {
    const host = await this.ensureHost(key, signal), decision = await host.decideNoteTrace(input, 60_000, signal), identity = host.requestIdentity();
    if (identity === null) throw host.error('plugin_host_response_mismatch', '文献决定缺少已完成请求的身份。');
    return {decision, instanceId: identity[0], requestId: identity[1]};
  }
  async ensureHost(key: string, signal?: AbortSignal): Promise<NativeHost> {
    if (this.host !== null) {
      if (this.host.packageKey() !== key) throw LiteratureTraceService.error('plugin_host_restart_required', '更换活动原生插件包需要重新启动应用。');
      if (this.host.isFailed()) {
        const error = LiteratureTraceService.error('plugin_host_cancelled', '上次文献决定已取消，旧连接不可复用。');
        await this.retire(error); if (error.cleanupError !== null || error.terminationError !== null) throw error;
      }
    }
    if (this.host === null) {
      const staging = new OwnedTask(async () => {await package_.accept(this.catalog, key, NativeProfile.NoteTraceDecision); return package_.stageFor(this.catalog, key, NativeProfile.NoteTraceDecision);},
        async staged => {try {await staged.inputDirectory?.[Symbol.asyncDispose]();} finally {await staged.directory[Symbol.asyncDispose]();}}, () => {this.cleanupFailed.value = true;});
      try {
        await deadline(10_000, async startupSignal => {
          let staged;
          try {staged = await staging.take(startupSignal);} catch (cause) {if (startupSignal.aborted || cause instanceof NativeHostError) throw cause; throw LiteratureTraceService.error('plugin_host_stage_failed', '原生插件资源准备任务未完成。');}
          this.host = NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision); await this.host.initialize(startupSignal);
        }, signal);
      } catch (cause) {staging.abort(); if (cause instanceof NativeWaitTimeout) throw LiteratureTraceService.error('plugin_host_startup_timeout', '原生插件准备／启动／握手超过10秒；此请求不会自动重放。'); throw cause;}
    }
    if (this.host === null) throw LiteratureTraceService.error('plugin_host_failed', '原生插件实例不可用。'); return this.host;
  }
  private async retire(error: NativeHostError): Promise<void> {
    const host = this.host; if (host === null) return; this.host = null; const cleanup = new CleanupGuard(this.cleanupFailed);
    try {await host.finishFailed(error); cleanup.finish(error);}
    finally {
      try {await host[Symbol.asyncDispose]();}
      catch (cause) {
        this.cleanupFailed.value = true;
        // Rust TempDir Drop cannot replace the request's declared failure.
        // Preserve the physical cleanup fault without exposing a private path.
        if (!(cause instanceof Error && 'code' in cause && 'syscall' in cause)) throw cause;
        error.addCleanup(`原生临时资源清理失败：${ioKind(cause)}`);
      } finally {cleanup[Symbol.dispose]();}
    }
  }
  async finishDomain<T>(result: SerdeResult<T, NativeHostError>): Promise<T> {
    if ('Ok' in result) return result.Ok;
    if (this.host !== null && (this.host.isFailed() || result.Err.code === 'plugin_host_response_mismatch' || this.stopping)) await this.retire(result.Err);
    throw result.Err;
  }
  writeResource(...args: WithoutOwner<Parameters<typeof writeResourceImpl>>): ReturnType<typeof writeResourceImpl> {
    return writeResourceImpl(this, ...args);
  }
  /** Physical shutdown proof; JavaScript object references are not operation leases. */
  operationOwnersReleased(): boolean {return this.stopping && this.stopped.signal.aborted && this.host === null && !this.cleanupFailed.value && this.doiOperations.isIdle() && this.hostMutex.isIdle();}
  async shutdown(): Promise<void> {
    this.stopping = true; this.stopped.abort(LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭原生插件。'));
    const operations = await this.doiOperations.write();
    try {
      const slot = await this.hostMutex.acquire();
      try {
        const host = this.host;
        if (host !== null) {
          this.host = null; const cleanup = new CleanupGuard(this.cleanupFailed);
          try {await host.shutdown(); cleanup.finish(null);} catch (cause) {cleanup.finish(cause instanceof NativeHostError ? cause : null); throw cause;}
          finally {cleanup[Symbol.dispose](); await host[Symbol.asyncDispose]();}
        }
      } finally {slot.release();}
      if (this.cleanupFailed.value) {const error = LiteratureTraceService.error('plugin_host_cleanup_blocked', '原生实例或输入未确认收尾；不能报告关闭成功。'); error.addCleanup('先前原生实例或输入清理失败。'); throw error;}
    } finally {operations.release();}
  }
}
