// Original core/ai/structured_resource_validation/explicit.rs, Workbench c54f796.
import type {Connection} from '../../storage/connection.mts';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../../runtime-plugins/native/safe-database-error.mts';
import type {SnapshotEvidenceRow} from '../paper-reading-contracts.mts';
import type {AiEvidenceBundle} from '../model.mts';
import {AiError} from '../error.mts';
import {loadBundle} from '../evidence-repository.mts';
import {text, integer, type SqlRow} from '../sql-values.mts';
import {anchorStatus, bundle, item} from '../structured-resource-validation.mts';
import {Failure, FailureCause} from './flow.mts';
export class SourceReadFailure extends Error {
  private constructor(readonly data: PluginDataError | null) {super('source read failed');}
  static static(): SourceReadFailure {return new SourceReadFailure(null);}
  static native(error: PluginDataError): SourceReadFailure {return new SourceReadFailure(error);}
}
export interface ExplicitReadingEvidence {snapshotHash(db: Connection, snapshot: string, paper: string): Promise<string | null>; snapshotEvidenceRows(db: Connection, snapshot: string): Promise<readonly SnapshotEvidenceRow[]>}
export class ExplicitEvidenceError extends Error {
  constructor(message: string, readonly data: PluginDataError | null = null, readonly nonDataRead: FailureCause | null = null) {super(message);}
  static read(message: string, cause: SourceReadFailure): ExplicitEvidenceError {return new ExplicitEvidenceError(message, cause.data, cause.data === null ? FailureCause.SourceReadUnavailable : null);}
  static sql(message: string, cause: unknown): ExplicitEvidenceError {return new ExplicitEvidenceError(message, null, FailureCause.SourceDatabase(SafeDatabaseError.sql('source-read', cause)));}
  intoFailure(): Failure<string> {return new Failure(this.message, this.data === null ? this.nonDataRead ?? FailureCause.Original : FailureCause.SourceData(this.data));}
}
export const explicitEvidence = explicitEvidenceFor;
export async function explicitEvidenceFor(reading: ExplicitReadingEvidence, db: Connection, paper: string, source: string): Promise<AiEvidenceBundle> {
  if (source.startsWith('anchor:')) {
    const anchor = source.slice('anchor:'.length); let row: SqlRow | undefined;
    try {row = await db.get("select s.attachment_id,s.content_sha256,s.page_index,s.quote_exact,s.quote_prefix,s.quote_suffix,coalesce(a.content_sha256,'') as current_sha from source_anchors s left join attachments a on a.id=s.attachment_id where s.id=?1 and s.item_id=?2", [anchor, paper]) as SqlRow | undefined;} catch (cause) {throw ExplicitEvidenceError.sql('无法读取保存的原文锚点', cause);}
    if (!row) throw new ExplicitEvidenceError('原文锚点不存在或属于其他文献');
    const sourceItem = item(paper, anchor, text(row, 'attachment_id'), text(row, 'content_sha256'), integer(row, 'page_index'), text(row, 'quote_exact'));
    sourceItem.anchorId = anchor; sourceItem.quotePrefix = text(row, 'quote_prefix'); sourceItem.quoteSuffix = text(row, 'quote_suffix'); sourceItem.currentAnchorStatus = anchorStatus(text(row, 'current_sha'), text(row, 'content_sha256'));
    return bundle(`anchor:${anchor}`, 'structured-anchor-v1', [sourceItem]);
  }
  let found: SqlRow | undefined;
  try {found = await db.get('select id from ai_evidence_bundles where id=?1 or run_id=?1', [source]) as SqlRow | undefined;} catch (cause) {throw ExplicitEvidenceError.sql('无法读取冻结来源', cause);}
  if (found) {
    let value: AiEvidenceBundle; try {value = await loadBundle(db, text(found, 'id'));} catch (cause) {if (cause instanceof AiError && cause.kind === 'Database') throw ExplicitEvidenceError.sql(cause.message, cause.databaseError); throw new ExplicitEvidenceError(String(cause));}
    if (value.items.some(value => value.paperId !== paper)) throw new ExplicitEvidenceError('冻结来源属于其他文献'); return value;
  }
  let belongs: boolean; try {belongs = (await reading.snapshotHash(db, source, paper)) !== null;} catch (cause) {throw ExplicitEvidenceError.read('无法读取冻结来源', cause as SourceReadFailure);}
  if (!belongs) throw new ExplicitEvidenceError('冻结来源不存在或属于其他文献');
  let rows; try {rows = await reading.snapshotEvidenceRows(db, source);} catch (cause) {throw ExplicitEvidenceError.read('无法读取冻结原文', cause as SourceReadFailure);}
  return bundle(source, 'structured-resource-v1', rows.map(([id, attachment, sha, page, quote, currentSha]) => {const value = item(paper, id, attachment, sha, page, quote); value.currentAnchorStatus = anchorStatus(currentSha, sha); return value;}));
}
