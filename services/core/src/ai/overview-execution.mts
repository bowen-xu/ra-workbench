// Original core/ai/overview_execution.rs. Full original overview/portrait orchestration.
import {AiEvidenceBundleSerde} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import type {AiRun, GenerationMessage, GenerationResponse, ProviderUsage} from './generation-support.mts';
import type {AiEvidenceBundle} from './candidate-contracts.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import {AiError} from './error.mts';
import {hashText, now} from './run-manager.mts';
export * as native from './overview-execution/native.mts';
export interface OverviewHost<Model> {
  resolveStage(): Promise<string>; begin(kind: string, input: string | null): Promise<string>;
  complete(stage: string, output: string | null, started: bigint): Promise<void>; fail(stage: string, error: AiError, started: bigint): Promise<void>; progress(): void;
  validateEvidence(run: AiRun, bundle: AiEvidenceBundle): Promise<void>; messages(run: AiRun, bundle: AiEvidenceBundle): Promise<readonly GenerationMessage[]>;
  resolveBundle(run: AiRun): Promise<AiEvidenceBundle>; prepareModel(): Promise<Model>;
  generate(model: Model, inputHash: string | null, messages: readonly GenerationMessage[]): Promise<GenerationResponse>;
  persistCandidate(run: string, bundle: AiEvidenceBundle, content: string, retry: boolean): Promise<string>; finish(usage: ProviderUsage): Promise<void>;
}
export async function executeOverview<Model>(host: OverviewHost<Model>, run: AiRun, signal: CancellationSignal): Promise<void> {
  const resolvedHash = await host.resolveStage(), retrievalStarted = now(), retrievalStage = await host.begin('retrieving', resolvedHash);
  if (signal.isCancelled()) {const error = new AiError('Canceled'); await host.fail(retrievalStage, error, retrievalStarted); throw error;}
  let bundle: AiEvidenceBundle;
  try {bundle = await host.resolveBundle(run);} catch (cause) {const error = asAi(cause); await host.fail(retrievalStage, error, retrievalStarted); throw error;}
  let raw: string; try {raw = new TextDecoder().decode(AiEvidenceBundleSerde.encode(bundle));} catch {throw new AiError('InvalidInput', '无法规范化概要 Evidence Bundle');}
  const evidenceHash = hashText(raw); await host.complete(retrievalStage, evidenceHash, retrievalStarted); host.progress();
  const extractionStarted = now(), extractionStage = await host.begin('extracting_evidence', evidenceHash);
  try {await host.validateEvidence(run, bundle);} catch (cause) {const error = asAi(cause); await host.fail(extractionStage, error, extractionStarted); throw error;}
  const extractedHash = hashText(`overview-evidence:${bundle.id}`); await host.complete(extractionStage, extractedHash, extractionStarted); host.progress();
  const model = await host.prepareModel(), messages = await host.messages(run, bundle), response = await host.generate(model, extractedHash, messages);
  const validationStarted = now(), validationStage = await host.begin('validating', hashText(response.content)); let candidateHash: string;
  try {candidateHash = await host.persistCandidate(run.id, bundle, response.content, run.overviewRetry !== null);} catch (cause) {const error = asAi(cause); await host.fail(validationStage, error, validationStarted); throw error;}
  await host.complete(validationStage, candidateHash, validationStarted); host.progress(); await host.finish(response.usage);
}
function asAi(cause: unknown): AiError {return cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
