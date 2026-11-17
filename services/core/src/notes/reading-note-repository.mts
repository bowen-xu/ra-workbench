// Original core/notes/reading_note_repository.rs, Workbench c54f796.
import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import type {NoteDocument, NoteDocumentBlock, ReadingNoteBlock, ReadingNoteDraft, ReadingNoteListQuery, ReadingNoteUpdate, NoteStatusUpdate, SourceSelectorV2, SourceRect} from './model.mts';
import {readingNoteTypeToBlockType, sourceSelectorIsValidFor, validateStatus, SourceSelectorV2Serde, SourceRectSerde} from './model.mts';
import {NotesError} from './error.mts';
import {loadDocumentValue, plainText, writeBlocks} from './document-repository.mts';
import {updatePageIn, setPageStatusFrom} from './page-repository.mts';
import {moveIn} from './position-note.mts';
import {deferredTransaction} from './transaction.mts';
import {jsonParse, readText, readOptionalText, readInteger, readBoolean, type SqlRow} from './sql-values.mts';
const RectsSerde = defineSerde<readonly SourceRect[]>({kind: 'array', item: {kind: 'ref', resolve: () => SourceRectSerde.shape}});

async function databaseResult<T>(operation: () => Promise<T>): Promise<T> {
  try {return await operation();}
  catch (cause) {if (cause instanceof NotesError) throw cause; throw NotesError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
}
async function stringList(connection: Connection, sql: string, id: string): Promise<string[]> {
  const rows = await connection.all(sql, [id]) as SqlRow[];
  return rows.map(row => {const value = Object.values(row)[0]; if (typeof value !== 'string') throw NotesError.fromDatabase(new TypeError('Invalid column type: expected TEXT')); return value;});
}
function sourceState(noteType: string, anchorId: string | null, paperExists: boolean, paperTrashed: boolean, currentSha256: string | null, storedSha256: string): string {
  if (!paperExists) return 'unavailable';
  if (paperTrashed) return 'paper_in_trash';
  if (anchorId === null) return 'page_only';
  if (currentSha256 !== null && currentSha256 !== storedSha256) return 'needs_relocation';
  return noteType === 'page_note' ? 'page_only' : 'exact';
}
export function readingNoteFrom(connection: Connection, id: string): Promise<ReadingNoteBlock> {
  return databaseResult(async () => {
    const note = await readingNoteMetadataFrom(connection, id), document = await loadDocumentValue(connection, note.pageId), lines: string[] = [];
    function collect(blocks: readonly NoteDocumentBlock[]): void {for (const block of blocks) {lines.push(plainText(block.content)); collect(block.children);}}
    collect(document.blocks); return {...note, body: lines.join('\n')};
  });
}
/** Source/lifecycle projection for search results; never opens canonical blocks. */
export function readingNoteMetadataFrom(connection: Connection, id: string): Promise<ReadingNoteBlock> {
  return databaseResult(async () => {
    // Aliases expose the original positional computed columns through the Node row API.
    const row = await connection.get(`select s.block_id, s.note_type, b.id, s.color, b.status, b.is_favorite,
                b.revision, b.created_at, b.updated_at, b.trashed_at,
                s.current_anchor_id, s.paper_id_snapshot, s.paper_title_snapshot,
                s.attachment_id_snapshot, s.content_sha256, s.page_index, s.page_label,
                s.rects_json, s.quote_exact, s.quote_prefix, s.quote_suffix, s.selector_json,
                exists(select 1 from bibliographic_items p where p.id = s.paper_id_snapshot) as paper_exists,
                exists(select 1 from bibliographic_items p where p.id = s.paper_id_snapshot and p.trashed_at is not null) as paper_trashed,
                (select a.content_sha256 from attachments a where a.id = s.attachment_id_snapshot) as current_sha256
         from note_pages b join reading_note_sources s on s.page_id = b.id
         where s.block_id = ?1 or s.page_id = ?1`, [id]) as SqlRow | undefined;
    if (row === undefined) throw new NotesError('NotFound');
    const noteType = readText(row, 'note_type'), pageId = readText(row, 'id'), anchorId = readOptionalText(row, 'current_anchor_id');
    const rawSelector = readOptionalText(row, 'selector_json'), rawRects = readText(row, 'rects_json');
    let selector: SourceSelectorV2 | null = null, rects: JsonValue;
    if (rawSelector !== null) {try {selector = SourceSelectorV2Serde.decode(new TextEncoder().encode(rawSelector));} catch { /* Original invalid legacy selector is absent. */ }}
    try {rects = jsonParse(rawRects);} catch {rects = [];}
    const storedSha256 = readText(row, 'content_sha256');
    const source = {anchorId, paperId: readText(row, 'paper_id_snapshot'), paperTitle: readText(row, 'paper_title_snapshot'),
      attachmentId: readText(row, 'attachment_id_snapshot'), contentSha256: storedSha256, pageIndex: readInteger(row, 'page_index'),
      pageLabel: readOptionalText(row, 'page_label'), rects, quoteExact: readText(row, 'quote_exact'), quotePrefix: readText(row, 'quote_prefix'),
      quoteSuffix: readText(row, 'quote_suffix'), selector,
      state: sourceState(noteType, anchorId, readBoolean(row, 'paper_exists'), readBoolean(row, 'paper_trashed'), readOptionalText(row, 'current_sha256'), storedSha256)};
    const projectIds = await stringList(connection, 'select project_id from project_note_pages where page_id = ?1 order by project_id', pageId);
    const tagIds = await stringList(connection, 'select tag_id from note_page_tags where page_id = ?1 order by tag_id', pageId);
    return {id: readText(row, 'block_id'), noteType, pageId, body: '', color: readText(row, 'color'), status: readText(row, 'status'),
      isFavorite: readBoolean(row, 'is_favorite'), revision: readInteger(row, 'revision'), source, projectIds, tagIds,
      createdAt: readText(row, 'created_at'), updatedAt: readText(row, 'updated_at'), trashedAt: readOptionalText(row, 'trashed_at')};
  });
}
export function listReadingNotesFrom(connection: Connection, query: ReadingNoteListQuery | null): Promise<ReadingNoteBlock[]> {
  return databaseResult(async () => {
    const status = query?.status ?? 'active'; if (!validateStatus(status)) throw new NotesError('InvalidInput', '阅读笔记状态无效');
    const noteType = query?.noteType ?? null;
    if (noteType !== null && readingNoteTypeToBlockType(noteType) === null) throw new NotesError('InvalidInput', '阅读笔记类型无效');
    const search = (query?.search ?? '').replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
    const requested = query?.limit ?? 500n, limit = requested < 1n ? 1n : requested > 1000n ? 1000n : requested;
    const rows = await connection.all(`select s.block_id from note_pages b join reading_note_sources s on s.page_id = b.id
         where b.status = ?1
           and (?2 is null or exists(select 1 from project_reading_notes x where x.block_id = s.block_id and x.project_id = ?2))
           and (?3 is null or exists(select 1 from reading_note_tags x where x.block_id = s.block_id and x.tag_id = ?3))
           and (?4 is null or s.paper_id_snapshot = ?4)
           and (?5 is null or s.note_type = ?5)
           and (?6 = '' or exists(select 1 from note_blocks t where t.page_id=b.id and t.plain_text like '%' || ?6 || '%') or s.quote_exact like '%' || ?6 || '%' or s.paper_title_snapshot like '%' || ?6 || '%')
           and (?7 = '' or s.block_id > ?7)
         order by s.block_id limit ?8`, [status, query?.projectId ?? null, query?.tagId ?? null, query?.paperId ?? null, noteType, search, query?.cursor ?? '', limit]) as SqlRow[];
    const notes: ReadingNoteBlock[] = [];
    for (const row of rows) notes.push(await readingNoteFrom(connection, readText(row, 'block_id')));
    return query?.sourceState === null || query?.sourceState === undefined ? notes : notes.filter(note => note.source.state === query.sourceState);
  });
}
export function createReadingNoteFrom(connection: Connection, draft: ReadingNoteDraft): Promise<ReadingNoteBlock> {
  return databaseResult(async () => {
    if (readingNoteTypeToBlockType(draft.noteType) === null) throw new NotesError('InvalidInput', '阅读笔记类型无效');
    if (draft.pageIndex < 0n) throw new NotesError('InvalidInput', 'PDF 页码无效');
    const blockId = await deferredTransaction(connection, async transaction => {
      const attachment = await transaction.get('select a.content_sha256, b.title, a.display_name from attachments a join bibliographic_items b on b.id = a.item_id where a.id = ?1 and a.item_id = ?2', [draft.attachmentId, draft.itemId]) as SqlRow | undefined;
      if (attachment === undefined) throw new NotesError('NotFound');
      const sha256 = readText(attachment, 'content_sha256'), paperTitle = readText(attachment, 'title'), attachmentName = readText(attachment, 'display_name');
      const blockId = draft.id ?? randomUUID(); let draftRects: string;
      try {draftRects = new TextDecoder().decode(RectsSerde.encode(draft.rects));} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
      let draftSelectorJson: string | null = null;
      if (draft.selector !== null) {
        if (!sourceSelectorIsValidFor(draft.selector, draft.pageIndex, sha256, draft.quoteExact)) throw new NotesError('InvalidInput', 'SourceSelectorV2 与当前附件或页范围不匹配');
        try {draftSelectorJson = new TextDecoder().decode(SourceSelectorV2Serde.encode(draft.selector));} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
      }
      let anchorId: string, pageLabel: string | null, rects: string, quoteExact: string, quotePrefix: string, quoteSuffix: string, selectorJson: string | null;
      if (draft.sourceAnchorId !== null) {
        const source = await transaction.get(`select page_label, rects_json, quote_exact, quote_prefix, quote_suffix, selector_json
                 from source_anchors
                 where id = ?1 and item_id = ?2 and attachment_id = ?3
                   and content_sha256 = ?4 and page_index = ?5`, [draft.sourceAnchorId, draft.itemId, draft.attachmentId, sha256, draft.pageIndex]) as SqlRow | undefined;
        if (source === undefined) throw new NotesError('InvalidInput', '所选来源锚点与当前附件版本或页码不匹配');
        anchorId = draft.sourceAnchorId; pageLabel = readOptionalText(source, 'page_label'); rects = readText(source, 'rects_json');
        quoteExact = readText(source, 'quote_exact'); quotePrefix = readText(source, 'quote_prefix'); quoteSuffix = readText(source, 'quote_suffix'); selectorJson = readOptionalText(source, 'selector_json');
      } else {
        anchorId = randomUUID(); pageLabel = draft.pageLabel; rects = draftRects; quoteExact = draft.quoteExact;
        quotePrefix = draft.quotePrefix ?? ''; quoteSuffix = draft.quoteSuffix ?? ''; selectorJson = draftSelectorJson;
        await transaction.run(`insert into source_anchors (id, item_id, attachment_id, content_sha256, selector_version, page_index, page_label, rects_json, quote_exact, quote_prefix, quote_suffix, selector_json, created_at)
                 values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
        [anchorId, draft.itemId, draft.attachmentId, sha256, draftSelectorJson === null ? 1 : 2, draft.pageIndex, draft.pageLabel, draftRects, draft.quoteExact, draft.quotePrefix ?? '', draft.quoteSuffix ?? '', draftSelectorJson]);
      }
      const color = draft.color ?? '#f4cf65', pageId = randomUUID(), title = [...paperTitle].slice(0, 240).join('');
      await transaction.run("insert into note_pages(id,title,position,status,is_favorite,revision,schema_version,created_at,updated_at) values (?1,?2,(select coalesce(max(position),-1)+1 from note_pages), 'active',0,0,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))", [pageId, title === '' ? '阅读笔记' : title]);
      await transaction.run('insert into reading_note_page_map(legacy_id,page_id) values (?1,?2)', [blockId, pageId]);
      const document: NoteDocument = {title: null, schemaVersion: 1n, pageId, blocks: draft.body.split('\n').map(text => ({id: randomUUID(), type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text, styles: []}]}, children: []}))};
      await writeBlocks(transaction, pageId, document.blocks, null, new Set());
      await transaction.run(`insert into reading_note_sources
         (block_id, page_id, note_type, color, current_anchor_id, paper_id_snapshot, paper_title_snapshot, attachment_id_snapshot,
          attachment_name_snapshot, content_sha256, page_index, page_label, rects_json, quote_exact,
          quote_prefix, quote_suffix, selector_json, locator_version, created_at, updated_at)
         values (?1, ?16, ?17, ?18, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      [blockId, anchorId, draft.itemId, paperTitle, draft.attachmentId, attachmentName, sha256, draft.pageIndex, pageLabel, rects, quoteExact, quotePrefix, quoteSuffix, selectorJson, selectorJson === null ? 1 : 2, pageId, draft.noteType, color]);
      await transaction.run("update note_index_state set state = 'dirty' where id = 1", []); return blockId;
    });
    return readingNoteFrom(connection, blockId);
  });
}
export function updateReadingNoteFrom(connection: Connection, request: ReadingNoteUpdate): Promise<ReadingNoteBlock> {
  return databaseResult(async () => {
    const current = await readingNoteFrom(connection, request.id);
    await deferredTransaction(connection, async transaction => {
      const page = await updatePageIn(transaction, {pageId: current.pageId, title: null, isFavorite: request.isFavorite, projectIds: request.projectIds, tagIds: request.tagIds, expectedRevision: request.expectedRevision});
      if (request.position !== null) await moveIn(transaction, current, request.position);
      if (request.color !== null) await transaction.run('update reading_note_sources set color=?2 where page_id=?1', [page.id, request.color]);
    });
    return readingNoteFrom(connection, request.id);
  });
}
export function setReadingNoteStatusFrom(connection: Connection, request: NoteStatusUpdate): Promise<ReadingNoteBlock> {
  return databaseResult(async () => {
    const current = await readingNoteFrom(connection, request.id);
    await setPageStatusFrom(connection, {...request, id: current.pageId}); return readingNoteFrom(connection, request.id);
  });
}
