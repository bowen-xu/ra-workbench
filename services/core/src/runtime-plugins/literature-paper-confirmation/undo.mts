// Original undo.rs. Whole-batch undo and marker-only reset preserve distinct journals and the original transaction.
import {randomUUID} from 'node:crypto';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ConfirmationJournal, type AiOverviewConfirmationUndoDraft, type AiOverviewConfirmationResult, type AiOverviewConfirmationBatch} from '../../ai/confirmation-support.mts';
import {AiError} from '../../ai/error.mts';
import type {Connection} from '../../storage/connection.mts';
import * as unitConfirmation from '../literature-reading-units/confirmation.mts';
import {mismatch, unitPolicy, type ConfirmationPolicy} from './index.mts';
import type {ConfirmationResources} from './resources.mts';
import type {ConfirmationRepository} from './repository.mts';
export async function undo<P>(repository: ConfirmationRepository<P>, draft: AiOverviewConfirmationUndoDraft): Promise<AiOverviewConfirmationResult> {
  repository.policy.decide({kind: 'request', request: {kind: 'undoOverview', draft: structuredClone(draft)}});
  if (draft.fieldKind !== null) return repository.resetField(draft.batchId, draft.fieldKind, draft.idempotencyKey);
  repository.policy.decide({kind: 'undoBatchKey', resetKeyExists: await repository.facts().resetKeyExists(draft.idempotencyKey)});
  const batch = await repository.facts().batch(draft.batchId);
  if (!batch.active) return {candidate: await repository.facts().candidate(batch.candidateId), batch};
  repository.policy.decide({kind: 'undoReplayKey', existingBatchId: await repository.facts().undoForKey(draft.idempotencyKey), requestedBatchId: draft.batchId, paper: false});
  return repository.commitUndo(batch, draft.idempotencyKey);
}
export async function apply<P>(tx: Connection, resources: ConfirmationResources, policy: ConfirmationPolicy<P>, batch: AiOverviewConfirmationBatch, key: string): Promise<void> {
  const journal = new ConfirmationJournal(tx);
  for (const field of batch.fieldConfirmations) {
    const previous = await journal.facts().previousSnapshot(field.id); let previousSnapshot;
    try {previousSnapshot = previous === null ? null : {some: decodeJsonValue(Buffer.from(previous))};} catch {throw new AiError('InvalidInput', '确认前快照已损坏');}
    await unitConfirmation.undo(resources.units, tx, {readingUnitId: field.targetReadingUnitId, expectedRevision: field.targetAppliedRevision, previousSnapshot, confirmationBatchId: batch.id}, input => unitPolicy(policy, field.id, input));
  }
  await journal.appendUndo(randomUUID(), batch.id, key);
  const remaining = await journal.facts().activeConfirmations(batch.candidateId), state = remaining === 0n ? await journal.facts().previousState(batch.id) : 'edited';
  await journal.setReviewState(batch.candidateId, state);
}
export async function applyReset<P>(tx: Connection, policy: ConfirmationPolicy<P>, batchId: string, fieldKind: string, key: string): Promise<string> {
  const journal = new ConfirmationJournal(tx), batch = await journal.facts().batch(batchId), selected = policy.decide({kind: 'resetField', batch: structuredClone(batch), fieldKind});
  if (selected.kind !== 'resetField') throw mismatch<P>();
  const field = selected.field, eligibility = policy.decide({kind: 'resetEligibility', field: structuredClone(field), existingResetId: await journal.facts().resetForKey(key), legacyKeyExists: await journal.facts().undoKeyExists(key)});
  if (eligibility.kind !== 'resetEligibility') throw mismatch<P>();
  if (eligibility.append) {
    await journal.appendReset(randomUUID(), field.id, key); const candidate = await journal.facts().candidate(batch.candidateId);
    const decision = policy.decide({kind: 'resetState', fieldActive: candidate.overviewFieldConfirmations.map(field => field.active), revisionEditorKinds: candidate.revisions.map(revision => revision.editorKind)});
    if (decision.kind !== 'resetState') throw mismatch<P>(); await journal.setReviewState(batch.candidateId, decision.state);
  }
  return batch.candidateId;
}
