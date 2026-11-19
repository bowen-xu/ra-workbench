// Original core/ai/page_evidence_storage.rs. Frozen page anchors and evidence publish together.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import {OwnedTransaction, settleWith, confirmWith, BoundaryError, type Outcome} from '../hbs-storage/boundary.mts';
import {PAGE_EVIDENCE_CONFIG_VERSION, type PreparedPageEvidence, type OverviewPageEvidence} from '@research-assistant/workbench-backend-sdk/generation/evidence';
import {Flow} from './structured-resource-validation/flow.mts';
import {GenerationStorageUnknown} from './generation-storage-failure.mts';
import {AiError} from './error.mts';
import {TaskEvidenceJournal, TaskEvidenceFacts, type AnchorEvidence, type AiEvidenceBundle} from './task-evidence-support.mts';
export async function persistPageEvidence(db: Connection, run: string, scope: string, rows: readonly PreparedPageEvidence[], explicitSettlement: boolean): Promise<AiEvidenceBundle> {
  const id = randomUUID(); await using tx = await OwnedTransaction.begin(db); let result: Outcome<void, Flow<AiError, never>>;
  try {
    const writer = new PageEvidenceWrite(tx.connection); await writer.journal().appendBundle(id, run, scope, PAGE_EVIDENCE_CONFIG_VERSION);
    for (const [ordinal, prepared] of rows.entries()) {
      const source = prepared.source; await writer.anchor(source);
      const row: AnchorEvidence = {...source, pageLabel: String(source.pageIndex + 1n)};
      await writer.journal().appendItem({bundle: id, citationKey: prepared.citationKey, ordinal: BigInt(ordinal), source: row, context: prepared.context, relation: 'direct_quote'});
    }
    result = {ok: true, value: undefined};
  } catch (cause) {result = {ok: false, error: Flow.original(cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))))};}
  const settled = await settleWith(tx, result, 'write', explicitSettlement, true, cause => AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))), () => new AiError('TemporaryUnavailable'));
  try {confirmWith(db, settled, explicitSettlement, () => new AiError('TemporaryUnavailable'));}
  catch (cause) {if (BoundaryError.isStatic(cause, (value): value is AiError => value instanceof AiError)) {if (cause.kind === 'failure' && explicitSettlement && cause.failure.needsRecovery()) throw new AiError('GenerationStorageUnknown', GenerationStorageUnknown.fromFailure(run, 'evidence_bundle', id, cause.failure)); throw cause.intoStatic();} throw cause;}
  return new TaskEvidenceFacts(db).loadBundle(id);
}
class PageEvidenceWrite {
  constructor(private readonly tx: Connection) {}
  journal(): TaskEvidenceJournal {return new TaskEvidenceJournal(this.tx);}
  async anchor(source: OverviewPageEvidence): Promise<void> {
    await this.tx.run(`insert into source_anchors
         (id, item_id, attachment_id, content_sha256, selector_version, page_index,
          page_label, rects_json, quote_exact, quote_prefix, quote_suffix, created_at)
         values (?1, ?2, ?3, ?4, 1, ?5, ?6, '[]', ?7, ?8, ?9,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         on conflict(id) do nothing`, [source.anchorId, source.paperId, source.attachmentId, source.contentSha256, source.pageIndex, String(source.pageIndex + 1n), source.quoteExact, source.quotePrefix, source.quoteSuffix]);
  }
}
