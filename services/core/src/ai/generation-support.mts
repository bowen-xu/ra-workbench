// Original core/ai/generation_support.rs. Existing stage/model capabilities do not select domain evidence or policy.
import type {AppHandle} from '../runtime/app-handle.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AiProviderSettings, AiRun} from './model.mts';
import type {AiEvidenceBundle} from './candidate-contracts.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {GenerationMessage, GenerationResponse, ProviderUsage} from './provider/model.mts';
import type {SequenceCounter} from './generation-policy.mts';
import * as tasks from './run-tasks.mts';
import * as manager from './run-manager.mts';
export {GeneratedCandidateCommit, savePreparedCandidateGuarded} from './candidate-repository.mts';
export {GenerationStorageUnknown} from './generation-storage-failure.mts';
export {previewFrozenOverviewEvidence} from './overview-evidence-repository.mts';
export {resolveSelection as resolveOverviewProfileSelection} from './overview-profile-repository.mts';
export {validateRetryShape as validateOverviewRetryShape} from './overview-retry-repository.mts';
export {policyInput as researchPolicyInput} from './research-execution.mts';
export {hashText} from './run-manager.mts';
export {RunCreateIdentities, insertPreparedRunGuarded, resolveTaskScope, scopeHash, validateFixedTaskScope, validateTaskBeforePolicy} from './run-repository.mts';
export type {PaperGenerationResponse, ProviderInput, ProviderMessage, ProviderMessageRole, VisionGenerationResponse} from './generation-contracts.mts';
export type {AiRun, AiTaskPreview, AiTaskSpecDraft} from './model.mts';
export type {GenerationMessage, GenerationResponse, GenerationRole, ProviderUsage} from './provider/model.mts';
export {loadBundle} from './evidence-repository.mts';
export function validateEvidenceBundle(bundle: AiEvidenceBundle, minimum: number | null): void {tasks.validateBundle(bundle, minimum);}
export class OverviewModel {constructor(readonly settings: AiProviderSettings) {}}
export class OverviewExecution {
  private readonly context: tasks.RunTaskContext;
  constructor(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal, sequence: SequenceCounter) {this.context = {app, store, credentials, run, signal, sequence};}
  resolveStage(): Promise<string> {return tasks.completePlaceholderStage(this.context, 'resolving_scope', this.context.run.scopeHash);}
  begin(kind: string, input: string | null): Promise<string> {return manager.beginStage(this.context.store, this.context.run.id, kind, input);}
  complete(stage: string, output: string | null, started: bigint): Promise<void> {return manager.completeStage(this.context.store, stage, output, null, started);}
  fail(stage: string, error: AiError, started: bigint): Promise<void> {return tasks.failTaskStage(this.context.store, stage, error, started);}
  progress(): void {manager.emitProgress(this.context.app, this.context.run.id, this.context.sequence);}
  async prepareModel(): Promise<OverviewModel> {return new OverviewModel(await tasks.loadSettings(this.context.store, this.context.credentials, this.context.run.providerId, this.context.run.modelId));}
  generate(model: OverviewModel, inputHash: string | null, messages: readonly GenerationMessage[]): Promise<GenerationResponse> {return tasks.generate(this.context, model.settings, inputHash, tasks.requestFor(this.context.run, model.settings, messages));}
  finish(usage: ProviderUsage): Promise<void> {return tasks.finishRun(this.context.store, this.context.run, 'needs_review', null, null, manager.usageTuple(usage));}
}
import type {AiError} from './error.mts';
