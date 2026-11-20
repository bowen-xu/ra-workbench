import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original document_repository/links.rs; unchanged references retain identity and opaque metadata.
import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import type {NoteDocumentBlock} from '../model.mts';
import {NotesError} from '../error.mts';
import {knownBlock} from '../document-validation.mts';
import {jsonParse, jsonString, jsonText, orderedValues, readText, type SqlRow} from '../sql-values.mts';
interface SemanticLink {sourceBlockId: string; targetKind: string; targetId: string; relationType: string; labelSnapshot: string; quoteSnapshot: string}
function collectInlineMentions(value: JsonValue, blockId: string, output: SemanticLink[]): void {
  const kind = jsonText(value, 'targetKind'), id = jsonText(value, 'targetId');
  if (jsonText(value, 'type') === 'mention' && kind !== undefined && id !== undefined && id !== '') output.push({sourceBlockId: blockId, targetKind: kind,
    targetId: id, relationType: 'mention', labelSnapshot: jsonText(value, 'labelSnapshot') ?? '研究对象', quoteSnapshot: ''});
  if (Array.isArray(value)) for (const child of value) collectInlineMentions(child, blockId, output);
  for (const child of orderedValues(value)) collectInlineMentions(child, blockId, output);
}
function collectSemanticLinks(blocks: readonly NoteDocumentBlock[], output: SemanticLink[]): void {
  for (const block of blocks) {
    if (!knownBlock(block.type)) {collectSemanticLinks(block.children, output); continue;}
    if (jsonText(block.content, 'kind') === 'reference') {
      const kind = jsonText(block.content, 'targetKind') ?? '', id = jsonText(block.content, 'targetId') ?? '';
      if (kind !== '' && id !== '') output.push({sourceBlockId: block.id, targetKind: kind, targetId: id, relationType: 'reference',
        labelSnapshot: jsonText(block.content, 'labelSnapshot') ?? '研究对象', quoteSnapshot: jsonText(block.content, 'quoteSnapshot') ?? ''});
    }
    collectInlineMentions(block.content, block.id, output); collectSemanticLinks(block.children, output);
  }
}
export async function replaceSemanticLinks(transaction: Connection, pageId: string, blocks: readonly NoteDocumentBlock[]): Promise<void> {
  const rows = await transaction.all(`select id, source_block_id, target_kind, target_id, relation_type, target_snapshot_json
             from note_links where source_page_id = ?1 and source_block_id is not null
             and relation_type in ('reference', 'mention')`, [pageId]) as SqlRow[];
  const existing = new Map<string, {sourceBlockId: string; id: string; raw: string}>();
  for (const row of rows) {
    const sourceBlockId = readText(row, 'source_block_id'), key = JSON.stringify([sourceBlockId, readText(row, 'target_kind'), readText(row, 'target_id'), readText(row, 'relation_type')]);
    existing.set(key, {sourceBlockId, id: readText(row, 'id'), raw: readText(row, 'target_snapshot_json')});
  }
  const links: SemanticLink[] = [], seen = new Set<string>(), opaqueIds = new Set<string>(); collectSemanticLinks(blocks, links);
  const opaque = (blocks: readonly NoteDocumentBlock[]): void => {
    for (const block of blocks) {if (block.type === 'unsupported' || !knownBlock(block.type)) opaqueIds.add(block.id); opaque(block.children);}
  };
  opaque(blocks);
  for (const link of links) {
    if (!['note_page', 'reading_note', 'paper', 'claim', 'manuscript'].includes(link.targetKind)) throw new NotesError('InvalidInput', '笔记链接目标类型无效');
    const key = JSON.stringify([link.sourceBlockId, link.targetKind, link.targetId, link.relationType]); if (seen.has(key)) continue; seen.add(key);
    const prior = existing.get(key); existing.delete(key); const id = prior?.id ?? randomUUID();
    let snapshot: JsonValue; try {snapshot = jsonParse(prior?.raw ?? '{}');} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
    if (!isJsonObject(snapshot)) throw new NotesError('InvalidInput', '笔记链接快照无法无损更新');
    snapshot = {...snapshot, labelSnapshot: link.labelSnapshot, quoteSnapshot: link.quoteSnapshot};
    await transaction.run(`insert into note_links
             (id, source_page_id, source_block_id, target_kind, target_id, relation_type, target_snapshot_json, created_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             on conflict(id) do update set target_snapshot_json=excluded.target_snapshot_json
             where note_links.target_snapshot_json<>excluded.target_snapshot_json`,
    [id, pageId, link.sourceBlockId, link.targetKind, link.targetId, link.relationType, jsonString(snapshot)]);
  }
  for (const prior of existing.values()) if (!opaqueIds.has(prior.sourceBlockId)) await transaction.run('delete from note_links where id=?1', [prior.id]);
}
