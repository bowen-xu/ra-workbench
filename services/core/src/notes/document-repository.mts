// Original core/notes/document_repository.rs at c54f796. Caller retains SQL ownership.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import {isMissingSqlColumn} from '../storage/sql-input-error.mts';
import type {NoteDocument, NoteDocumentBlock, NoteDocumentSnapshot, NoteRevisionSummary} from './model.mts';
import {NotesError} from './error.mts';
import {pageFrom} from './page-repository.mts';
import {jsonParse, jsonString, jsonField, jsonText, orderedValues, readText, readOptionalText, readInteger, readBoolean, requiredRow, type SqlRow} from './sql-values.mts';
export {saveDocumentFrom, saveDocumentIn, savePreservingIn} from './document-repository/save.mts';
interface FlatBlock {id: string; parentId: string | null; position: bigint; type: string; props: JsonValue; content: JsonValue}
export async function loadDocumentValue(connection: Connection, pageId: string): Promise<NoteDocument> {
  let header: SqlRow | undefined;
  try {header = await connection.get('select schema_version, coalesce(document_title,title) as title from note_pages where id = ?1', [pageId]) as SqlRow | undefined;}
  catch (cause) {
    // Only the missing deployed projection may fall back to metadata.
    if (!isMissingSqlColumn(cause, 'document_title')) throw cause;
    header = await connection.get('select schema_version, title from note_pages where id = ?1', [pageId]) as SqlRow | undefined;
  }
  if (header === undefined) throw new NotesError('NotFound');
  const schemaVersion = readInteger(header, 'schema_version'), title = readText(header, 'title');
  const values = await connection.all(`select id, parent_block_id, position, block_type, props_json, content_json
         from note_blocks where page_id = ?1 and scope_kind = 'page' and status = 'active'
         order by parent_block_id, position, id`, [pageId]) as SqlRow[];
  const rows: FlatBlock[] = values.map(row => {
    const rawProps = readText(row, 'props_json'), rawContent = readText(row, 'content_json');
    let props: JsonValue, content: JsonValue;
    try {props = jsonParse(rawProps);} catch {props = {};}
    try {content = jsonParse(rawContent);} catch {content = {kind: 'none'};}
    return {id: readText(row, 'id'), parentId: readOptionalText(row, 'parent_block_id'), position: readInteger(row, 'position'), type: readText(row, 'block_type'), props, content};
  });
  const known = new Set(rows.map(row => row.id)), grouped = new Map<string | null, FlatBlock[]>();
  for (const row of rows) {const key = row.parentId !== null && known.has(row.parentId) ? row.parentId : null;
    const values = grouped.get(key) ?? []; values.push(row); grouped.set(key, values);}
  for (const values of grouped.values()) values.sort((a, b) => a.position < b.position ? -1 : a.position > b.position ? 1 : Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
  const build = (parent: string | null): NoteDocumentBlock[] => {
    const values = grouped.get(parent) ?? []; grouped.delete(parent);
    return values.map(row => ({id: row.id, type: row.type, props: row.props, content: row.content, children: build(row.id)}));
  };
  return {schemaVersion, pageId, title, blocks: build(null)};
}
export async function loadDocumentFrom(connection: Connection, pageId: string): Promise<NoteDocumentSnapshot> {
  const page = await pageFrom(connection, pageId), document = await loadDocumentValue(connection, pageId); return {page, document};
}
export function plainText(content: JsonValue): string {
  const kind = jsonText(content, 'kind');
  if (kind === 'formula') return jsonText(content, 'source') ?? '';
  if (kind === 'extension') return jsonText(content, 'fallbackText') ?? '';
  if (kind === 'asset' || kind === 'reference') return (kind === 'asset' ? ['displayName', 'caption'] : ['labelSnapshot', 'quoteSnapshot'])
    .map(key => jsonText(content, key)).filter((value): value is string => value !== undefined).join(' ');
  const output: string[] = [];
  const collect = (value: JsonValue): void => {
    for (const key of ['text', 'source', 'labelSnapshot', 'fallbackText']) {const text = jsonText(value, key); if (text !== undefined) output.push(text);}
    if (Array.isArray(value)) for (const child of value) collect(child);
    for (const child of orderedValues(value)) collect(child);
  };
  collect(content); return output.join(' ');
}
export async function writeBlocks(transaction: Connection, pageId: string, blocks: readonly NoteDocumentBlock[], parentId: string | null, retained: Set<string>): Promise<void> {
  for (const [position, block] of blocks.entries()) {
    retained.add(block.id);
    const changed = await transaction.run(`insert into note_blocks
             (id, scope_kind, page_id, parent_block_id, position, block_type, props_json, content_json,
              plain_text, schema_version, revision, status, is_favorite, created_at, updated_at)
             values (?1, 'page', ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, 0, 'active', 0,
                     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             on conflict(id) do update set page_id = excluded.page_id,
                 parent_block_id = excluded.parent_block_id, position = excluded.position,
                 block_type = excluded.block_type, props_json = excluded.props_json,
                 content_json = excluded.content_json, plain_text = excluded.plain_text,
                 status = 'active', trashed_at = null,
                 updated_at = excluded.updated_at
             where note_blocks.page_id is not excluded.page_id
                or note_blocks.parent_block_id is not excluded.parent_block_id
                or note_blocks.position <> excluded.position
                or note_blocks.block_type <> excluded.block_type
                or note_blocks.props_json <> excluded.props_json
                or note_blocks.content_json <> excluded.content_json
                or note_blocks.plain_text <> excluded.plain_text
                or note_blocks.status <> 'active'`,
      [block.id, pageId, parentId, BigInt(position), block.type, jsonString(block.props), jsonString(block.content), plainText(block.content)]);
    const isAsset = jsonField(block.content, 'kind') === 'asset';
    const assetMatches = !isAsset || readBoolean(await requiredRow(transaction,
      'select exists(select 1 from note_block_assets where block_id=?1 and content_sha256=?2 and display_name=?3 and mime_type=?4) as value',
      [block.id, jsonText(block.content, 'assetId') ?? '', jsonText(block.content, 'displayName') ?? '附件', jsonText(block.content, 'mimeType') ?? 'application/octet-stream']), 'value');
    if (BigInt(changed.changes) === 0n && assetMatches) {await writeBlocks(transaction, pageId, block.children, block.id, retained); continue;}
    if (!isAsset) await transaction.run('delete from note_block_assets where block_id = ?1', [block.id]);
    if (isAsset) {
      const assetId = jsonText(block.content, 'assetId'); if (assetId === undefined) throw new NotesError('InvalidInput', '附件块缺少资产 ID');
      const displayName = jsonText(block.content, 'displayName') ?? '附件', mimeType = jsonText(block.content, 'mimeType') ?? 'application/octet-stream';
      await transaction.run('delete from note_block_assets where block_id=?1 and content_sha256<>?2', [block.id, assetId]);
      await transaction.run(`insert into note_block_assets
                 (block_id, content_sha256, display_name, mime_type, created_at)
                 values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 on conflict(block_id,content_sha256) do update set display_name=excluded.display_name, mime_type=excluded.mime_type
                 where note_block_assets.content_sha256 <> excluded.content_sha256 or note_block_assets.display_name <> excluded.display_name or note_block_assets.mime_type <> excluded.mime_type`,
      [block.id, assetId, displayName, mimeType]);
    }
    await writeBlocks(transaction, pageId, block.children, block.id, retained);
  }
}
export function childPageTargets(blocks: readonly NoteDocumentBlock[]): string[] {
  const targets: string[] = [], seen = new Set<string>();
  const visit = (blocks: readonly NoteDocumentBlock[], depth: number): void => {
    for (const block of blocks) {
      if (block.type === 'childPage') {
        if (depth !== 1) throw new NotesError('InvalidInput', '子页面块必须位于页面正文顶层');
        const target = jsonText(block.content, 'targetId') ?? '';
        if (target === '' || seen.has(target)) throw new NotesError('InvalidInput', '子页面块目标为空或重复'); seen.add(target); targets.push(target);
      }
      visit(block.children, depth + 1);
    }
  };
  visit(blocks, 1); return targets;
}
function revision(row: SqlRow): NoteRevisionSummary {
  return {id: readText(row, 'id'), pageId: readText(row, 'page_id'), pageRevision: readInteger(row, 'page_revision'), reason: readText(row, 'reason'),
    createdAt: readText(row, 'created_at'), isPinned: readBoolean(row, 'is_pinned')};
}
export async function listRevisionsFrom(connection: Connection, pageId: string): Promise<NoteRevisionSummary[]> {
  const rows = await connection.all(`select id, page_id, page_revision, reason, created_at, is_pinned from note_revisions
         where page_id = ?1 order by page_revision desc limit 100`, [pageId]) as SqlRow[]; return rows.map(revision);
}
export async function setRevisionPinnedFrom(connection: Connection, pageId: string, revisionId: string, isPinned: boolean): Promise<NoteRevisionSummary> {
  const changed = await connection.run('update note_revisions set is_pinned = ?3 where id = ?1 and page_id = ?2', [revisionId, pageId, isPinned ? 1 : 0]);
  if (BigInt(changed.changes) === 0n) throw new NotesError('NotFound');
  return revision(await requiredRow(connection, `select id, page_id, page_revision, reason, created_at, is_pinned
         from note_revisions where id = ?1 and page_id = ?2`, [revisionId, pageId]));
}
