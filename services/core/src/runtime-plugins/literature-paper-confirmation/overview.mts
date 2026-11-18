// Original overview.rs. Finite selected policy qualifies adoption; original Core journal and unit writers remain authoritative.
import {randomUUID} from 'node:crypto';
import type {PaperOverviewField, PaperOverviewPayload} from '../../ai/candidate-contracts.mts';
import {ConfirmationJournal, type AiCandidate, type AiOverviewFieldConfirmationDraft, type AiOverviewConfirmationResult} from '../../ai/confirmation-support.mts';
import {AiError} from '../../ai/error.mts';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import * as unitConfirmation from '../literature-reading-units/confirmation.mts';
import {mismatch, unitPolicy, type ConfirmationPolicy} from './index.mts';
import type {ConfirmationResources} from './resources.mts';
import type {ConfirmationRepository} from './repository.mts';
export interface Plan {candidate: AiCandidate; overview: PaperOverviewPayload; fields: readonly PaperOverviewField[]; draft: AiOverviewFieldConfirmationDraft; paperId: string; storedReviewState: string; batchId: string; populatedFieldCount: bigint;}
export async function confirm<P>(repository: ConfirmationRepository<P>, draft: AiOverviewFieldConfirmationDraft): Promise<AiOverviewConfirmationResult> {
  const decision = repository.policy.decide({kind: 'request', request: {kind: 'confirmOverview', draft: structuredClone(draft)}});
  if (decision.kind !== 'request' || decision.request.kind !== 'confirmOverview') throw mismatch<P>();
  const batchId = await repository.facts().batchForKey(draft.idempotencyKey);
  if (batchId !== null) {
    const batch = await repository.facts().batch(batchId);
    repository.policy.decide({kind: 'overviewReplay', requestedCandidateId: draft.candidateId, batchCandidateId: batch.candidateId});
    return {candidate: await repository.facts().candidate(draft.candidateId), batch};
  }
  const candidate = await repository.facts().candidate(draft.candidateId); await repository.facts().requireCompletedTurn(candidate.id);
  const storedReviewState = await repository.facts().storedReviewState(draft.candidateId);
  const qualified = repository.policy.decide({kind: 'overviewCandidate', storedReviewState, candidate: structuredClone(candidate), draft: structuredClone(draft)});
  if (qualified.kind !== 'overviewCandidate') throw mismatch<P>();
  const overview = qualified.qualified.overview, fields = repository.policy.decide({kind: 'overviewFields', overview: structuredClone(overview), requestedFields: [...draft.fieldKinds], confirmedFields: await repository.facts().fields(candidate.id)});
  if (fields.kind !== 'overviewFields') throw mismatch<P>();
  // Human adoption does not replace independent evidence/citation/semantic assessments.
  return repository.commitFields({candidate, overview, fields: fields.fields, draft, paperId: qualified.qualified.paperId, storedReviewState, batchId: randomUUID(), populatedFieldCount: qualified.qualified.populatedFieldCount});
}
export async function apply<P>(tx: Connection, resources: ConfirmationResources, policy: ConfirmationPolicy<P>, plan: Plan): Promise<void> {
  const journal = new ConfirmationJournal(tx);
  await journal.appendBatch({id: plan.batchId, candidate: plan.candidate.id, revision: plan.candidate.currentRevision, scope: plan.draft.scopeKind, paper: plan.paperId, project: null, previousState: plan.storedReviewState, key: plan.draft.idempotencyKey});
  for (const field of plan.fields) {
    const decision = policy.decide({kind: 'overviewField', candidate: structuredClone(plan.candidate), overview: structuredClone(plan.overview), field: structuredClone(field)});
    if (decision.kind !== 'overviewField') throw mismatch<P>();
    const prepared = decision.plan, anchorIds = await resources.anchors.apply(tx, prepared.anchors);
    if ('Err' in prepared.unit) throw AiError.fromCandidateValidation(prepared.unit.Err); const unit = prepared.unit.Ok;
    const confirmation = await unitConfirmation.confirm(resources.units, tx, {templateField: unit.templateField, projectId: null, paperId: plan.paperId, unitKind: unit.unitKind, title: unit.title, body: unit.body, provenanceKind: unit.provenanceKind, epistemicRole: unit.epistemicRole, anchorIds, candidateId: plan.candidate.id, candidateRevision: plan.candidate.currentRevision}, input => unitPolicy(policy, field.field, input));
    if ('Err' in prepared.hash) throw AiError.fromCandidateValidation(prepared.hash.Err);
    let previousSnapshot: string | null = null;
    if (confirmation.previousSnapshot !== null) {try {previousSnapshot = Buffer.from(encodeCanonicalJsonValue(confirmation.previousSnapshot.some)).toString();} catch {throw new AiError('InvalidInput', '无法保存确认前快照');}}
    await journal.appendField({id: randomUUID(), batch: plan.batchId, candidate: plan.candidate.id, revision: plan.candidate.currentRevision, field: field.field, hash: prepared.hash.Ok, decision: unit.decisionKind, target: confirmation.readingUnitId, appliedRevision: confirmation.appliedRevision, previousSnapshot});
  }
  const confirmedCount = await journal.facts().distinctActiveFields(plan.candidate.id);
  if (confirmedCount >= 0n && confirmedCount === plan.populatedFieldCount) await journal.setReviewState(plan.candidate.id, await journal.facts().hasHumanEdit(plan.candidate.id) ? 'accepted_after_edit' : 'accepted_unchanged');
}
