// Original core/ai/candidate_repository/generated.rs. One immutable publication per run with explicit settlement.
import {randomUUID, createHash} from 'node:crypto';
import type {Connection} from '../../storage/connection.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {runMut} from '../../data-interface/guarded-transaction.mts';
import {OwnedTransaction, settleWith, confirmWith, BoundaryError, type Outcome} from '../../hbs-storage/boundary.mts';
import {GenerationStorageUnknown} from '../generation-storage-failure.mts';
import {Flow} from '../structured-resource-validation/flow.mts';
import {AiError} from '../error.mts';
import type {GenerationPolicySource, PreparedCandidate} from '../generation-policy.mts';
import type {AiEvidenceBundle} from '../model.mts';
import {text, boolean, requiredRow, type SqlRow} from '../sql-values.mts';
export class GeneratedCandidateCommit {
  constructor(readonly id: string, private readonly originalPayloadHash: string) {}
  payloadHash(): string {return this.originalPayloadHash;}
}
export async function saveGeneratedCandidate(policy: GenerationPolicySource, connection: Connection, runId: string, bundle: AiEvidenceBundle, content: string): Promise<GeneratedCandidateCommit> {return savePreparedCandidate(connection, runId, bundle, await policy.generated(connection, runId, bundle, content));}
export function savePreparedCandidate(connection: Connection, runId: string, bundle: AiEvidenceBundle, prepared: PreparedCandidate): Promise<GeneratedCandidateCommit> {return saveWith(connection, runId, bundle, prepared, 'Legacy');}
type Settlement = 'Legacy' | 'Explicit';
async function saveWith(connection: Connection, runId: string, bundle: AiEvidenceBundle, prepared: PreparedCandidate, settlement: Settlement): Promise<GeneratedCandidateCommit> {
  const candidateKind = prepared.kind, payloadJson = prepared.canonicalJson, payloadHash = createHash('sha256').update(payloadJson).digest('hex');
  const existing = await connection.get(`select id, original_payload_hash
             from ai_candidates where run_id = ?1`, [runId]) as SqlRow | undefined;
  if (existing !== undefined) {if (text(existing, 'original_payload_hash') === payloadHash) return new GeneratedCandidateCommit(text(existing, 'id'), text(existing, 'original_payload_hash')); throw new AiError('InvalidInput', '该运行已保存不同的候选；原结果未被覆盖');}
  const candidateId = randomUUID(); await using tx = await OwnedTransaction.begin(connection); let result: Outcome<GeneratedCandidateCommit, Flow<AiError, never>>;
  try {
    await tx.connection.run(`insert into ai_candidates
         (id, run_id, evidence_bundle_id, candidate_kind, schema_version,
          current_revision, review_state, validation_status, original_payload_hash,
          created_at, updated_at)
         values (?1, ?2, ?3, ?4, 1, 1, 'unreviewed',
                 'valid', ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [candidateId, runId, bundle.id, candidateKind, payloadHash]);
    await tx.connection.run(`insert into ai_candidate_revisions
         (id, candidate_id, revision, payload_json, payload_hash, editor_kind,
          source_run_id, parent_revision, change_reason, created_at)
         values (?1, ?2, 1, ?3, ?4, 'ai', ?5, null, 'provider_generation',
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [randomUUID(), candidateId, payloadJson, payloadHash, runId]);
    if (boolean(await requiredRow(tx.connection, "select exists(select 1 from sqlite_master where type='table' and name='agent_legacy_ai_run_bindings') as value", []), 'value')) await tx.connection.run('update agent_legacy_ai_run_bindings set candidate_id = ?2 where ai_run_id = ?1', [runId, candidateId]);
    result = {ok: true, value: new GeneratedCandidateCommit(candidateId, payloadHash)};
  } catch (cause) {result = {ok: false, error: Flow.original(asAi(cause))};}
  const explicit = settlement === 'Explicit', settled = await settleWith(tx, result, 'write', explicit, true, asAi, () => new AiError('TemporaryUnavailable'));
  try {return confirmWith(connection, settled, explicit, () => new AiError('TemporaryUnavailable'));}
  catch (cause) {if (BoundaryError.isStatic(cause, (value): value is AiError => value instanceof AiError)) {if (explicit && cause.kind === 'failure' && cause.failure.needsRecovery()) throw new AiError('GenerationStorageUnknown', GenerationStorageUnknown.fromFailure(runId, 'candidate', candidateId, cause.failure)); throw cause.intoStatic();} throw cause;}
}
export async function savePreparedCandidateGuarded(connection: DatabaseGuard, runId: string, bundle: AiEvidenceBundle, prepared: PreparedCandidate): Promise<GeneratedCandidateCommit> {
  if (connection.raw.inTransaction) {connection.requireRecovery(); throw new AiError('GenerationStorageUnknown', GenerationStorageUnknown.unsettled(runId, 'candidate', 'begin', 'sql_transaction_already_open'));}
  const result = await runMut(connection, async db => {
    try {const value = await saveWith(db, runId, bundle, prepared, 'Explicit'); return {value: {ok: true, value} as const, unknown: db.inTransaction};}
    catch (cause) {return {value: {ok: false, error: asAi(cause)} as const, unknown: db.inTransaction || cause instanceof AiError && cause.kind === 'GenerationStorageUnknown'};}
  });
  if (!result.ok) throw result.error; return result.value;
}
function asAi(cause: unknown): AiError {return cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
