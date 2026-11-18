// Original core/ai/research_execution.rs. Original research stage and failure ordering.
import {AiEvidenceBundleSerde} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import type {ResearchPromptInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/research';
import type {OverviewHost} from './overview-execution.mts';
import type {AiRun} from './generation-support.mts';
import type {AiEvidenceBundle} from './candidate-contracts.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import {AiError} from './error.mts';
import {hashText, now} from './run-manager.mts';
export async function executeResearchTask<Model>(host: OverviewHost<Model>, run: AiRun, signal: CancellationSignal): Promise<void> {
  const resolvedHash = await host.resolveStage(), retrievalStarted = now(), retrievalStage = await host.begin('retrieving', resolvedHash);
  if (signal.isCancelled()) {const error = new AiError('Canceled'); await host.fail(retrievalStage, error, retrievalStarted); throw error;}
  let bundle: AiEvidenceBundle; try {bundle = await host.resolveBundle(run);} catch (cause) {const error = asAi(cause); await host.fail(retrievalStage, error, retrievalStarted); throw error;}
  let raw: string; try {raw = new TextDecoder().decode(AiEvidenceBundleSerde.encode(bundle));} catch {throw new AiError('InvalidInput', '无法规范化研究 Evidence Bundle');}
  const evidenceHash = hashText(raw); await host.complete(retrievalStage, evidenceHash, retrievalStarted); host.progress();
  const extractionStarted = now(), extractionStage = await host.begin('extracting_evidence', evidenceHash);
  try {await host.validateEvidence(run, bundle);} catch (cause) {const error = asAi(cause); await host.fail(extractionStage, error, extractionStarted); throw error;}
  const extractedHash = hashText(`research-evidence:${bundle.id}`); await host.complete(extractionStage, extractedHash, extractionStarted); host.progress();
  const model = await host.prepareModel(), messages = await host.messages(run, bundle), response = await host.generate(model, extractedHash, messages);
  const validationStarted = now(), validationStage = await host.begin('validating', hashText(response.content)); let candidate: string;
  try {candidate = await host.persistCandidate(run.id, bundle, response.content, false);} catch (cause) {const error = asAi(cause); await host.fail(validationStage, error, validationStarted); throw error;}
  await host.complete(validationStage, candidate, validationStarted); host.progress(); await host.finish(response.usage);
}
export function policyInput(run: AiRun, bundle: AiEvidenceBundle): ResearchPromptInputV1 {
  return {taskKind: run.taskKind, userGoal: run.userGoal, matrixContext: run.matrixSynthesisContext, validationStatus: bundle.validationStatus,
    items: bundle.items.map(item => ({citationKey: item.citationKey, paperId: item.paperId, paperTitle: item.paperTitle, quoteExact: item.quoteExact, contextText: item.contextText, contentSha256: item.contentSha256, pageIndex: item.pageIndex, validationStatus: item.validationStatus}))};
}
function asAi(cause: unknown): AiError {return cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
