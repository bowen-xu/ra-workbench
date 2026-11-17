// Original core/ai/overview_execution/native.rs. Native waits receive captured facts and no SQL guard.
import type {AppStore} from '../../storage/app-store.mts';
import type {NoteTraceBinding} from '../../runtime-plugins/literature-trace/binding.mts';
import type {OverviewHost} from '../overview-execution.mts';
import {OverviewExecution, OverviewModel, validateEvidenceBundle, type AiRun, type GenerationMessage, type GenerationResponse, type ProviderUsage} from '../generation-support.mts';
import type {AiEvidenceBundle} from '../candidate-contracts.mts';
import type {AiError} from '../error.mts';
export class NativeOverviewHost implements OverviewHost<OverviewModel> {
  constructor(readonly execution: OverviewExecution, readonly store: AppStore, readonly binding: NoteTraceBinding) {}
  resolveStage(): Promise<string> {return this.execution.resolveStage();}
  begin(kind: string, input: string | null): Promise<string> {return this.execution.begin(kind, input);}
  complete(stage: string, output: string | null, started: bigint): Promise<void> {return this.execution.complete(stage, output, started);}
  fail(stage: string, error: AiError, started: bigint): Promise<void> {return this.execution.fail(stage, error, started);}
  progress(): void {this.execution.progress();}
  async validateEvidence(run: AiRun, bundle: AiEvidenceBundle): Promise<void> {
    if (['reference_extraction', 'matrix_synthesis'].includes(run.taskKind)) return this.binding.service.validateResearchEvidence(this.binding.packageKey, run, bundle);
    if (run.taskKind === 'paper_suggestions') return validateEvidenceBundle(bundle, null);
    return this.binding.service.validatePortraitEvidence(this.binding.packageKey, bundle);
  }
  async messages(run: AiRun, bundle: AiEvidenceBundle): Promise<readonly GenerationMessage[]> {
    if (['reference_extraction', 'matrix_synthesis'].includes(run.taskKind)) return this.binding.service.researchMessages(this.binding.packageKey, run, bundle);
    if (run.taskKind === 'paper_suggestions') return this.binding.service.suggestionMessages(this.binding.packageKey, run, bundle);
    // Original portrait prompt is supplied by the shared submission's Native task preparation.
    return [];
  }
  resolveBundle(run: AiRun): Promise<AiEvidenceBundle> {
    if (run.taskKind === 'matrix_synthesis') return this.binding.service.persistMatrixTaskEvidence(this.store.clone(), this.binding.packageKey, run.id);
    if (run.taskKind === 'reference_extraction') return this.binding.service.persistSelectionTaskEvidence(this.store.clone(), this.binding.packageKey, run.id);
    if (run.taskKind === 'paper_suggestions') return this.binding.service.persistPageTaskEvidence(this.store.clone(), this.binding.packageKey, run.id);
    return this.binding.service.portraitEvidence(this.store.clone(), this.binding.packageKey, run);
  }
  prepareModel(): Promise<OverviewModel> {return this.execution.prepareModel();}
  generate(model: OverviewModel, hash: string | null, messages: readonly GenerationMessage[]): Promise<GenerationResponse> {return this.execution.generate(model, hash, messages);}
  async persistCandidate(run: string, bundle: AiEvidenceBundle, content: string, _retry: boolean): Promise<string> {return (await this.binding.service.saveAnalysisCandidate(this.store.clone(), this.binding.packageKey, run, bundle, content)).payloadHash();}
  finish(usage: ProviderUsage): Promise<void> {return this.execution.finish(usage);}
}
