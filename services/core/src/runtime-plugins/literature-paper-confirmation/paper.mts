// Original paper.rs. Partial module commits retain exact loop position and failures across finite Native waits.
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {AiPaperReviewConfirmationDraftSerde, type AiPaperReviewConfirmationDraft, type AiPaperReviewConfirmationUndoDraft, type AiPaperReviewConfirmationBatch, type AiPaperReviewConfirmationResult, type AiPaperReviewOverviewTargetDraft} from '@research-assistant/workbench-backend-sdk/paper-confirmation/contracts';
import {AiError, type AiFailureDetails} from '../../ai/error.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {NativeHostError, NativeProfile} from '../native/index.mts';
import {mismatch, type ConfirmationState} from './index.mts';
import {intoFlow, type ConfirmationRepository, type PendingMetadataUndo} from './repository.mts';
import * as overview from './overview.mts';
import * as overviewUndo from './undo.mts';
export interface ConfirmProgress {draft: AiPaperReviewConfirmationDraft; requestJson: string; batchId: string; metadataIndex: number; overviewIndex: number; failures: string[];}
export interface UndoProgress {draft: AiPaperReviewConfirmationUndoDraft; batch: AiPaperReviewConfirmationBatch; overviewIndex: number; pendingMetadata: PendingMetadataUndo[] | null; metadataIndex: number; failures: string[];}
export async function confirm<P>(repository: ConfirmationRepository<P>, draft: AiPaperReviewConfirmationDraft, state: ConfirmationState): Promise<AiPaperReviewConfirmationResult> {
  const resumed = state.confirm !== null;
  if (state.confirm === null) {
    const decision = repository.policy.decide({kind: 'request', request: {kind: 'confirmPaper', draft}});
    if (decision.kind !== 'request' || decision.request.kind !== 'confirmPaper') throw mismatch<P>(); draft = decision.request.draft;
    let requestJson; try {requestJson = Buffer.from(AiPaperReviewConfirmationDraftSerde.encode(draft)).toString();} catch {throw new AiError('InvalidInput', '无法保存文献确认范围');}
    const stored = await repository.paperBatchForKey(draft.idempotencyKey); let batchId;
    if (stored !== null) {repository.policy.decide({kind: 'paperReplay', paperId: draft.paperId, requestJson, storedPaperId: stored[1], storedRequestJson: stored[2]}); batchId = stored[0];}
    else {repository.policy.decide({kind: 'paperExists', exists: await repository.paperExists(draft.paperId)}); batchId = randomUUID(); await repository.insertPaperBatch(batchId, draft, requestJson);}
    state.confirm = {draft, requestJson, batchId, metadataIndex: 0, overviewIndex: 0, failures: []};
  }
  const progress = state.confirm;
  if (resumed && !isDeepStrictEqual(await repository.paperBatchForKey(progress.draft.idempotencyKey), [progress.batchId, progress.draft.paperId, progress.requestJson])) throw changed<P>();
  while (progress.metadataIndex < progress.draft.metadataFieldNames.length) {
    const field = progress.draft.metadataFieldNames[progress.metadataIndex]!;
    await record<P>(() => repository.confirmMetadataField(progress.batchId, progress.draft.paperId, field), progress.failures, `基础信息 ${field}`, repository.policy.explicitSettlement());
    progress.metadataIndex++; repository.policy.completeModule();
  }
  while (progress.overviewIndex < progress.draft.overviewTargets.length) {
    const target = progress.draft.overviewTargets[progress.overviewIndex]!;
    await record<P>(() => confirmTarget(repository, progress.batchId, progress.draft, target), progress.failures, `结构化阅读候选 ${target.candidateId}`, repository.policy.explicitSettlement());
    progress.overviewIndex++; repository.policy.completeModule();
  }
  try {return await repository.paperResult(progress.batchId, [...progress.failures]);} catch (cause) {throw Flow.original(cause as AiError);}
}
export async function undo<P>(repository: ConfirmationRepository<P>, draft: AiPaperReviewConfirmationUndoDraft, state: ConfirmationState): Promise<AiPaperReviewConfirmationResult> {
  if (state.undo === null) {
    repository.policy.decide({kind: 'request', request: {kind: 'undoPaper', draft: structuredClone(draft)}});
    const batch = await repository.paperBatch(draft.batchId);
    if (!batch.active) {try {return await repository.paperResult(batch.id, []);} catch (cause) {throw Flow.original(cause as AiError);}}
    repository.policy.decide({kind: 'undoReplayKey', existingBatchId: await repository.paperUndoForKey(draft.idempotencyKey), requestedBatchId: draft.batchId, paper: true});
    state.undo = {draft, batch, overviewIndex: 0, pendingMetadata: null, metadataIndex: 0, failures: []};
  }
  const progress = state.undo;
  while (progress.overviewIndex < progress.batch.overviewBatchIds.length) {
    const batchId = progress.batch.overviewBatchIds[progress.overviewIndex]!;
    if (await repository.facts().batchIsActive(batchId)) await record<P>(async () => {await overviewUndo.undo(repository, {fieldKind: null, batchId, idempotencyKey: `paper-review-undo:${progress.batch.id}:${batchId}`});}, progress.failures, '结构化阅读', repository.policy.explicitSettlement());
    progress.overviewIndex++; repository.policy.completeModule();
  }
  progress.pendingMetadata ??= await repository.loadPendingMetadataUndo(progress.batch.id);
  while (progress.metadataIndex < progress.pendingMetadata.length) {
    const confirmation = progress.pendingMetadata[progress.metadataIndex]!;
    await record<P>(() => repository.undoMetadataField(progress.batch, confirmation), progress.failures, `基础信息 ${confirmation.fieldName}`, repository.policy.explicitSettlement());
    progress.metadataIndex++; repository.policy.completeModule();
  }
  const remainingMetadata = await repository.remainingMetadata(progress.batch.id), remainingOverviews = await repository.remainingOverviews(progress.batch.id);
  if (remainingMetadata === 0n && remainingOverviews === 0n) await repository.appendPaperUndo(randomUUID(), progress.batch.id, progress.draft.idempotencyKey);
  try {return await repository.paperResult(progress.batch.id, [...progress.failures]);} catch (cause) {throw Flow.original(cause as AiError);}
}
async function confirmTarget<P>(repository: ConfirmationRepository<P>, batch: string, draft: AiPaperReviewConfirmationDraft, target: AiPaperReviewOverviewTargetDraft): Promise<void> {
  const candidate = await repository.facts().candidate(target.candidateId); await repository.facts().requireCompletedTurn(candidate.id);
  repository.policy.decide({kind: 'paperTarget', candidate, paperId: draft.paperId});
  const result = await overview.confirm(repository, {candidateId: target.candidateId, candidateRevision: target.candidateRevision, fieldKinds: [...target.fieldKinds], scopeKind: 'paper', projectId: draft.projectId, idempotencyKey: `paper-review:${batch}:${target.candidateId}`});
  await repository.linkOverview(batch, result.batch.id);
}
async function record<P>(operation: () => Promise<void>, failures: string[], label: string, explicit: boolean): Promise<void> {
  try {await operation();} catch (cause) {
    const error = intoFlow<P>(cause);
    if (error.kind === 'fail') {
      const original = error.failure.error, nativeCode = original.kind === 'NativeWorkflow' ? (original.detail as AiFailureDetails).code : null;
      if (!explicit || nativeCode === 'invalid_input' || nativeCode === 'storage_error' || original.kind !== 'NativeWorkflow' && original.kind !== 'GenerationStorageUnknown') {failures.push(`${label}：${original.message}`); return;}
    }
    throw error;
  }
}
function changed<P>(): Flow<AiError, P> {return Flow.original(new AiError('NativeWorkflow', {code: 'plugin_host_source_changed', failure: NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_source_changed', '文献确认批次来源已变化，请重新载入。')}));}
