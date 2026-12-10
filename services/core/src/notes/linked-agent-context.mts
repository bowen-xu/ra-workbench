// Original core/notes/reading_agent_context.rs, Workbench c54f796.
import {createHash} from 'node:crypto';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {defineSerde, readShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import {NoteContextError, materializeIn as ordinaryMaterializeIn, type NoteContextPreview} from './agent-context.mts';
import {SourceRectSerde, SourceSelectorV2Serde, sourceSelectorIsValidFor} from './model.mts';
import type {SourceRect} from './model.mts';
import {jsonParse, jsonString, readInteger, readText, readOptionalText, type SqlRow} from './sql-values.mts';
import {observeLinkedNoteRecord, type ObservedReadingRecord} from './linked-source-questions.mts';

const OWNER_ID = 'sourceId', OWNER_TITLE = 'sourceTitle';
function requireObservedText(raw: Readonly<Record<string, unknown>>, key: string): string {
  const value = raw[key];
  if (typeof value !== 'string') throw new NoteContextError('Unavailable');
  return value;
}
function requireObservedOptionalText(raw: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = raw[key];
  if (value === null) return null;
  if (typeof value !== 'string') throw new NoteContextError('Unavailable');
  return value;
}
function requireObservedBigInt(raw: Readonly<Record<string, unknown>>, key: string): bigint {
  const value = raw[key];
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/u.test(value)) return BigInt(value);
  throw new NoteContextError('Unavailable');
}
function decodeObservedRecord(record: ObservedReadingRecord): {
  readonly pageId: string;
  readonly noteType: string;
  readonly extraBytes: bigint;
  readonly source: {[key: string]: JsonValue};
} {
  const {raw} = record;
  const titleSnapshot = requireObservedText(raw, OWNER_TITLE);
  const rects = requireObservedText(raw, 'rects');
  const quoteExact = requireObservedText(raw, 'quoteExact');
  const quotePrefix = requireObservedText(raw, 'quotePrefix');
  const quoteSuffix = requireObservedText(raw, 'quoteSuffix');
  const selector = requireObservedOptionalText(raw, 'selector');
  const extraBytes = BigInt(
    Buffer.byteLength(titleSnapshot) + Buffer.byteLength(rects)
      + Buffer.byteLength(quoteExact) + Buffer.byteLength(quotePrefix)
      + Buffer.byteLength(quoteSuffix) + (selector === null ? 0 : Buffer.byteLength(selector)),
  );
  return {
    pageId: record.pageId,
    noteType: record.noteType,
    extraBytes,
    source: {
      anchorId: requireObservedOptionalText(raw, 'anchorId'),
      [OWNER_ID]: requireObservedText(raw, OWNER_ID),
      [OWNER_TITLE]: titleSnapshot,
      attachmentId: requireObservedText(raw, 'attachmentId'),
      contentSha256: requireObservedText(raw, 'contentSha256'),
      pageIndex: requireObservedBigInt(raw, 'pageIndex'),
      pageLabel: requireObservedOptionalText(raw, 'pageLabel'),
      rects,
      quoteExact,
      quotePrefix,
      quoteSuffix,
      selector,
      locatorVersion: requireObservedBigInt(raw, 'locatorVersion'),
    },
  };
}

export const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SAFE = 9_007_199_254_740_991n;
export interface Request {readonly readingNoteId: string; readonly expectedRevision: bigint}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {
  readingNoteId: {shape: {kind: 'uuid'}}, expectedRevision: {shape: {kind: 'i64'}},
}});
const GeometrySerde = defineSerde<readonly SourceRect[]>({kind: 'array', item: {kind: 'ref', resolve: () => SourceRectSerde.shape}});
export function validate(request: Request): void {
  if (request.readingNoteId === '00000000-0000-0000-0000-000000000000' || request.expectedRevision < 0n || request.expectedRevision > MAX_SAFE) throw new NoteContextError('InvalidInput');
}
export async function agentPreviewLinkedNoteContext(store: AppStore, request: Request): Promise<NoteContextPreview> {
  return {schemaVersion: 1, source: await materialize(store, request)};
}
/** Frozen evidence neither grants disclosure nor follows references into the library. */
export async function materialize(store: AppStore, request: Request): Promise<ContextText> {
  validate(request);
  let observed: {readonly record: ObservedReadingRecord | null} | undefined;
  try {observed = await observeLinkedNoteRecord(store.contextSourceProviders(), request.readingNoteId);}
  catch {throw new NoteContextError('Unavailable');}
  try {return await store.query(async db => {
    try {await db.exec('BEGIN DEFERRED');} catch {throw new NoteContextError('Unavailable');}
    try {return await materializeIn(db, request, observed);}
    finally {try {await db.exec('ROLLBACK');} catch { /* Original read Transaction Drop is best-effort. */ }}
  });} catch (cause) {if (cause instanceof NoteContextError) throw cause; throw new NoteContextError('Unavailable');}
}
export async function materializeIn(
  db: Connection,
  request: Request,
  observed?: {readonly record: ObservedReadingRecord | null},
): Promise<ContextText> {
  validate(request); const id = request.readingNoteId; let revision: bigint, status: string, bytes: bigint, schemaVersion: bigint;
  let noteType: string, pageId: string, source: {[key: string]: JsonValue};
  if (observed !== undefined) {
    if (observed.record === null) throw new NoteContextError('Unavailable');
    const decoded = decodeObservedRecord(observed.record);
    try {
      const row = await db.get(`select b.revision,b.status,coalesce((select sum(length(cast(t.content_json as blob))+length(cast(t.props_json as blob))) from note_blocks t where t.page_id=b.id),0) as bytes,b.schema_version
         from note_pages b where b.id=?1`, [decoded.pageId]) as SqlRow | undefined;
      if (row === undefined) throw new NoteContextError('Unavailable');
      revision = readInteger(row, 'revision'); status = readText(row, 'status'); bytes = readInteger(row, 'bytes') + decoded.extraBytes; schemaVersion = readInteger(row, 'schema_version');
    } catch {throw new NoteContextError('Unavailable');}
    if (status !== 'active' || schemaVersion !== 1n) throw new NoteContextError('Unavailable');
    if (revision !== request.expectedRevision) throw new NoteContextError('Conflict');
    if (bytes > BigInt(MAX_BYTES)) throw new NoteContextError('Budget');
    noteType = decoded.noteType; pageId = decoded.pageId; source = decoded.source;
  } else {
    try {
      const row = await db.get(`select b.revision,b.status,coalesce((select sum(length(cast(t.content_json as blob))+length(cast(t.props_json as blob))) from note_blocks t where t.page_id=b.id),0)+
         length(cast(s.source_title_snapshot as blob))+length(cast(s.rects_json as blob))+
         length(cast(s.quote_exact as blob))+length(cast(s.quote_prefix as blob))+
         length(cast(s.quote_suffix as blob))+coalesce(length(cast(s.selector_json as blob)),0) as bytes,b.schema_version
         from note_pages b join reading_note_source_snapshots s on s.page_id=b.id
         where s.block_id=?1`, [id]) as SqlRow | undefined;
      if (row === undefined) throw new NoteContextError('Unavailable');
      revision = readInteger(row, 'revision'); status = readText(row, 'status'); bytes = readInteger(row, 'bytes'); schemaVersion = readInteger(row, 'schema_version');
    } catch {throw new NoteContextError('Unavailable');}
    if (status !== 'active' || schemaVersion !== 1n) throw new NoteContextError('Unavailable');
    if (revision !== request.expectedRevision) throw new NoteContextError('Conflict');
    if (bytes > BigInt(MAX_BYTES)) throw new NoteContextError('Budget');
    try {
      const row = await db.get(`select s.note_type,b.id,s.current_anchor_id,s.source_id_snapshot,s.source_title_snapshot,
         s.attachment_id_snapshot,s.content_sha256,s.page_index,s.page_label,s.rects_json,
         s.quote_exact,s.quote_prefix,s.quote_suffix,s.selector_json,s.locator_version
         from note_pages b join reading_note_source_snapshots s on s.page_id=b.id where s.block_id=?1`, [id]) as SqlRow;
      noteType = readText(row, 'note_type'); pageId = readText(row, 'id');
      source = {anchorId: readOptionalText(row, 'current_anchor_id'), [OWNER_ID]: readText(row, 'source_id_snapshot'), [OWNER_TITLE]: readText(row, 'source_title_snapshot'),
        attachmentId: readText(row, 'attachment_id_snapshot'), contentSha256: readText(row, 'content_sha256'), pageIndex: readInteger(row, 'page_index'),
        pageLabel: readOptionalText(row, 'page_label'), rects: readText(row, 'rects_json'), quoteExact: readText(row, 'quote_exact'),
        quotePrefix: readText(row, 'quote_prefix'), quoteSuffix: readText(row, 'quote_suffix'), selector: readOptionalText(row, 'selector_json'), locatorVersion: readInteger(row, 'locator_version')};
    } catch {throw new NoteContextError('Unavailable');}
  }
  try {pageId = readShape({kind: 'uuid'}, pageId) as string;}
  catch {throw new NoteContextError('Unavailable');}
  const document = await ordinaryMaterializeIn(db, {pageId, expectedRevision: revision, blockId: null});
  let content: JsonValue;
  try {
    content = jsonParse(document.text);
    if (typeof source.rects !== 'string') throw new NoteContextError('Unavailable');
    const rects = jsonParse(source.rects); if (!Array.isArray(rects)) throw new NoteContextError('Unavailable');
    const geometry = GeometrySerde.decode(new TextEncoder().encode(source.rects));
    if (geometry.some(rect => ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0)) throw new NoteContextError('Unavailable');
    source.rects = rects;
    if (typeof source.selector === 'string') {
      const raw = source.selector, selector = jsonParse(raw);
      if (selector === null || typeof selector !== 'object' || Array.isArray(selector)) throw new NoteContextError('Unavailable');
      const checked = SourceSelectorV2Serde.decode(new TextEncoder().encode(raw));
      if (typeof source.pageIndex !== 'bigint' || typeof source.contentSha256 !== 'string' || typeof source.quoteExact !== 'string'
        || !sourceSelectorIsValidFor(checked, source.pageIndex, source.contentSha256, source.quoteExact)) throw new NoteContextError('Unavailable');
      source.selector = selector;
    }
    if (source.locatorVersion !== (source.selector === null ? 1n : 2n) || typeof source.pageIndex !== 'bigint' || source.pageIndex < 0n || source.pageIndex > MAX_SAFE
      || typeof source.contentSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(source.contentSha256)) throw new NoteContextError('Unavailable');
  } catch {throw new NoteContextError('Unavailable');}
  const anchor = jsonString({schemaVersion: 1n, readingNoteId: id, noteRevision: revision, sourceAnchorId: source.anchorId ?? null,
    [OWNER_ID]: source[OWNER_ID] ?? null, attachmentId: source.attachmentId ?? null, contentSha256: source.contentSha256 ?? null,
    pageIndex: source.pageIndex ?? null, locatorVersion: source.locatorVersion ?? null});
  const text = jsonString({schemaVersion: 1n, readingNoteId: id, noteRevision: revision, noteType, content, source});
  if (Buffer.byteLength(text) > MAX_BYTES) throw new NoteContextError('Budget');
  return {sourceId: `reading-note:${request.readingNoteId}`, kind: 'note', resourceId: id,
    revision: `revision:${revision}:sha256:${createHash('sha256').update(text).digest('hex')}`, anchor, text};
}
