// Original analysis/execution.rs. Native policy reuses the existing Core analysis/Docling runtime.
import type {CancellationSignal} from '../../ai/provider/cancellation.mts';
import type {AnalysisExecution, AnalysisHost, PreparedWorkflow} from '../../ai/analysis-support.mts';
import {AiCommandError} from '../../ai/error.mts';
import type {DoclingPaperOverviewDraft, PaperAnalysisStartDraft, PaperAnalysisWorkflow} from '../../ai/paper-analysis-contracts.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {prepareAnalysisWorkflow, completeAnalysisOverview, failAnalysisAttempt} from '../literature-trace/service/analysis-workflow.mts';
export class NativeAnalysisHost implements AnalysisHost {
  constructor(readonly store: AppStore, readonly execution: AnalysisExecution, readonly service: LiteratureTraceService, readonly key: string) {}
  prepareSources(draft: PaperAnalysisStartDraft): Promise<void> {return this.execution.prepareSources(draft.paperId, draft.attachmentIds);}
  prepare(draft: PaperAnalysisStartDraft): Promise<PreparedWorkflow> {return prepareAnalysisWorkflow(this.service, this.store, this.key, draft);}
  overview(draft: DoclingPaperOverviewDraft, signal: CancellationSignal): Promise<string> {return this.execution.overview(draft, signal);}
  complete(workflow: string, run: string): Promise<PaperAnalysisWorkflow> {return completeAnalysisOverview(this.service, this.store, this.key, workflow, run);}
  async failure(workflow: string, code: string, message: string): Promise<PaperAnalysisWorkflow> {try {return await failAnalysisAttempt(this.service, this.store, this.key, {workflowId: workflow, turnKind: 'paper_overview', errorCode: code, errorMessage: message});} catch (cause) {throw AiCommandError.fromAnalysisWorkflow(cause);}}
}
