// Original core/ai/selection_evidence_storage.rs. Core owns original publication and explicit settlement.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import {OwnedTransaction, settleWith, confirmWith, BoundaryError, type Outcome} from '../hbs-storage/boundary.mts';
import {Flow} from './structured-resource-validation/flow.mts';
import {GenerationStorageUnknown} from './generation-storage-failure.mts';
import {AiError} from './error.mts';
import {TaskEvidenceJournal, TaskEvidenceFacts, type AnchorEvidence, type AiEvidenceBundle} from './task-evidence-support.mts';
export async function persistSelectionEvidence(db: Connection, run: string, scope: string, source: AnchorEvidence, context: string, explicitSettlement: boolean): Promise<AiEvidenceBundle> {
  const id = randomUUID(); await using tx = await OwnedTransaction.begin(db); let result: Outcome<void, Flow<AiError, never>>;
  try {
    const journal = new TaskEvidenceJournal(tx.connection); await journal.appendBundle(id, run, scope, 'selection-anchor-v1');
    const rows = [['ev-quote', 'direct_quote', source.quoteExact], ['ev-context', 'context', context]] as const;
    for (const [ordinal, [key, relation, value]] of rows.entries()) await journal.appendItem({bundle: id, citationKey: key, ordinal: BigInt(ordinal), source, context: value, relation});
    result = {ok: true, value: undefined};
  } catch (cause) {result = {ok: false, error: Flow.original(cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))))};}
  const settled = await settleWith(tx, result, 'write', explicitSettlement, true, cause => AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))), () => new AiError('TemporaryUnavailable'));
  try {confirmWith(db, settled, explicitSettlement, () => new AiError('TemporaryUnavailable'));}
  catch (cause) {
    if (BoundaryError.isStatic(cause, (value): value is AiError => value instanceof AiError)) {if (cause.kind === 'failure' && explicitSettlement && cause.failure.needsRecovery()) throw new AiError('GenerationStorageUnknown', GenerationStorageUnknown.fromFailure(run, 'evidence_bundle', id, cause.failure)); throw cause.intoStatic();} throw cause;
  }
  return new TaskEvidenceFacts(db).loadBundle(id);
}
