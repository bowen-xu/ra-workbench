// Original core/ai/suggestion_execution.rs. Original suggestion stage and frozen candidate-kind checks.
import {AiEvidenceBundleSerde} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import type {OverviewHost} from './overview-execution.mts';
import {validateEvidenceBundle, type AiRun} from './generation-support.mts';
import type {AiEvidenceBundle} from './candidate-contracts.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import {AiError} from './error.mts';
import {hashText, now} from './run-manager.mts';
export async function executeSuggestions<Model>(host: OverviewHost<Model>, run: AiRun, signal: CancellationSignal): Promise<void> {
  const resolvedHash = await host.resolveStage(), retrievalStarted = now(), retrievalStage = await host.begin('retrieving', resolvedHash);
  if (signal.isCancelled()) {const error = new AiError('Canceled'); await host.fail(retrievalStage, error, retrievalStarted); throw error;}
  let bundle: AiEvidenceBundle; try {bundle = await host.resolveBundle(run);} catch (cause) {const error = asAi(cause); await host.fail(retrievalStage, error, retrievalStarted); throw error;}
  let raw: string; try {raw = new TextDecoder().decode(AiEvidenceBundleSerde.encode(bundle));} catch {throw new AiError('InvalidInput', '无法规范化建议 Evidence Bundle');}
  const evidenceHash = hashText(raw); await host.complete(retrievalStage, evidenceHash, retrievalStarted); host.progress();
  const extractionStarted = now(), extractionStage = await host.begin('extracting_evidence', evidenceHash);
  try {validateEvidenceBundle(bundle, null);} catch (cause) {const error = asAi(cause); await host.fail(extractionStage, error, extractionStarted); throw error;}
  const extractedHash = hashText(`suggestion-evidence:${bundle.id}`); await host.complete(extractionStage, extractedHash, extractionStarted); host.progress();
  if (run.suggestionCandidateKind === null) throw new AiError('InvalidInput', '建议运行缺少冻结候选类型');
  const model = await host.prepareModel(), messages = await host.messages(run, bundle), response = await host.generate(model, extractedHash, messages);
  const validationStarted = now(), validationStage = await host.begin('validating', hashText(response.content)); let candidate: string;
  try {candidate = await host.persistCandidate(run.id, bundle, response.content, false);} catch (cause) {const error = asAi(cause); await host.fail(validationStage, error, validationStarted); throw error;}
  await host.complete(validationStage, candidate, validationStarted); host.progress(); await host.finish(response.usage);
}
function asAi(cause: unknown): AiError {return cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
