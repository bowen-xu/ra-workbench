// Original core/ai/matrix_evidence_storage.rs.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import {OwnedTransaction, settleWith, confirmWith, BoundaryError, type Outcome} from '../hbs-storage/boundary.mts';
import {Flow} from './structured-resource-validation/flow.mts';
import {GenerationStorageUnknown} from './generation-storage-failure.mts';
import {AiError} from './error.mts';
import {TaskEvidenceJournal, TaskEvidenceFacts, type AnchorEvidence, type AiEvidenceBundle, type AiEvidencePreview} from './task-evidence-support.mts';
export async function persistMatrixEvidence(db: Connection, run: string, scope: string, sources: readonly AnchorEvidence[], rows: readonly AiEvidencePreview[], explicitSettlement: boolean): Promise<AiEvidenceBundle> {
  const id = randomUUID(); await using tx = await OwnedTransaction.begin(db); let result: Outcome<void, Flow<AiError, never>>;
  try {
    const journal = new TaskEvidenceJournal(tx.connection); await journal.appendBundle(id, run, scope, 'matrix-cell-revisions-v1');
    for (let ordinal = 0; ordinal < Math.min(sources.length, rows.length); ordinal++) {const source = sources[ordinal]!, row = rows[ordinal]!; await journal.appendItem({bundle: id, citationKey: row.citationKey, ordinal: BigInt(ordinal), source, context: row.contextText, relation: row.relationKind});}
    result = {ok: true, value: undefined};
  } catch (cause) {result = {ok: false, error: Flow.original(cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))))};}
  const settled = await settleWith(tx, result, 'write', explicitSettlement, true, cause => AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))), () => new AiError('TemporaryUnavailable'));
  try {confirmWith(db, settled, explicitSettlement, () => new AiError('TemporaryUnavailable'));}
  catch (cause) {if (BoundaryError.isStatic(cause, (value): value is AiError => value instanceof AiError)) {if (cause.kind === 'failure' && explicitSettlement && cause.failure.needsRecovery()) throw new AiError('GenerationStorageUnknown', GenerationStorageUnknown.fromFailure(run, 'evidence_bundle', id, cause.failure)); throw cause.intoStatic();} throw cause;}
  return new TaskEvidenceFacts(db).loadBundle(id);
}
