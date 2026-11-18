// Original page_entry_lifecycle.rs. Entrances, not ordinary links, own page lifecycle.
import type {Connection} from '../storage/connection.mts';
import type {NoteDocument, NoteDocumentBlock} from './model.mts';
import {NotesError} from './error.mts';
import {loadDocumentValue} from './document-repository.mts';
import {read as readPageState} from './text-change-set.mts';
import {synchronizeMetadata} from '../agent/text-tools/note-review/index.mts';
import {jsonText, jsonField, readText, readOptionalText, readBoolean, requiredRow, type SqlRow} from './sql-values.mts';
const sorted = (ids: Iterable<string>): string[] => [...ids].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
export function targets(blocks: readonly NoteDocumentBlock[]): Set<string> {
  const result = new Set<string>();
  for (const block of blocks) {
    const target = jsonText(block.content, 'targetId');
    if ((block.type === 'childPage' || block.type === 'researchObjectReference' && jsonField(block.props, 'pageEntry') === true)
      && jsonText(block.content, 'kind') === 'reference' && jsonText(block.content, 'targetKind') === 'note_page' && target !== undefined) result.add(target);
    for (const id of targets(block.children)) result.add(id);
  }
  return new Set(sorted(result));
}
function legacy(blocks: readonly NoteDocumentBlock[], target: string): NoteDocumentBlock | null {
  for (const block of blocks) {if (block.type === 'childPage' && jsonText(block.content, 'targetId') === target) return block;
    const nested = legacy(block.children, target); if (nested !== null) return nested;} return null;
}
async function heldElsewhere(tx: Connection, source: string, target: string): Promise<boolean> {
  return readBoolean(await requiredRow(tx, `select exists(select 1 from note_blocks b join note_pages p on p.id=b.page_id
         where b.page_id<>?1 and b.scope_kind='page' and b.status='active' and p.status='active'
         and json_extract(b.content_json,'$.kind')='reference' and json_extract(b.content_json,'$.targetKind')='note_page'
         and json_extract(b.content_json,'$.targetId')=?2
         and (b.block_type='childPage' or (b.block_type='researchObjectReference' and json_extract(b.props_json,'$.pageEntry')=1))) as value`, [source, target]), 'value');
}
/** undefined=None, null=Some(None), string=Some(Some(parent)), preserving Option<Option<String>>. */
async function status(tx: Connection, id: string, desired: string, parentOverride: string | null | undefined): Promise<void> {
  const before = await readPageState(tx, id), parent = parentOverride === undefined ? before.parentId : parentOverride;
  if (before.status === desired && before.parentId === parent) return;
  await tx.run(`update note_pages set status=?2,parent_page_id=?3,
        trashed_at=case when ?2='trashed' then strftime('%Y-%m-%dT%H:%M:%fZ','now') else null end,
        revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1`, [id, desired, parent]);
  const after = await readPageState(tx, id);
  try {await synchronizeMetadata(tx, before, after);} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
}
async function graph(tx: Connection, id: string, source: string, depth: number, seen: Set<string>, out: string[]): Promise<void> {
  if (id === source) throw new NotesError('InvalidInput', '页面入口不能形成生命周期环路');
  if (depth > 64 || seen.size > 20_000) throw new NotesError('InvalidInput', '页面入口结构超过安全限制');
  if (seen.has(id)) return; seen.add(id);
  if (!readBoolean(await requiredRow(tx, 'select exists(select 1 from note_pages where id=?1) as value', [id]), 'value')) return;
  const document = await loadDocumentValue(tx, id); out.push(id);
  for (const child of targets(document.blocks)) await graph(tx, child, source, depth + 1, seen, out);
}
export async function reconcile(tx: Connection, before: NoteDocument, after: NoteDocument): Promise<void> {
  const old = targets(before.blocks), next = targets(after.blocks);
  if (next.has(after.pageId)) throw new NotesError('InvalidInput', '页面入口不能指向自身');
  for (const id of next) if (!old.has(id)) {
    const row = await tx.get('select status,parent_page_id from note_pages where id=?1', [id]) as SqlRow | undefined;
    if (row === undefined) throw new NotesError('InvalidInput', '页面入口目标不存在');
    const current = readText(row, 'status'), parent = readOptionalText(row, 'parent_page_id'), tree: string[] = [];
    await graph(tx, id, after.pageId, 0, new Set(), tree);
    const block = legacy(after.blocks, id); let parentOverride: string | null | undefined;
    if (block !== null) {
      const proven = readBoolean(await requiredRow(tx, "select exists(select 1 from note_blocks where id=?1 and page_id=?2 and block_type='childPage' and json_extract(content_json,'$.targetId')=?3) as value", [block.id, after.pageId, id]), 'value');
      if (proven && parent !== after.pageId) parentOverride = after.pageId;
    } else if (current === 'trashed') parentOverride = null;
    if (current === 'trashed' || parentOverride !== undefined) await status(tx, id, 'active', parentOverride);
    if (current === 'trashed') for (const child of tree.slice(1)) {
      if (readText(await requiredRow(tx, 'select status from note_pages where id=?1', [child]), 'status') === 'trashed') await status(tx, child, 'active', undefined);
    }
  }
  for (const id of old) if (!next.has(id)) {
    const current = readText(await requiredRow(tx, 'select status from note_pages where id=?1', [id]), 'status'); if (current === 'trashed') continue;
    if (await heldElsewhere(tx, after.pageId, id)) {
      const parent = readOptionalText(await requiredRow(tx, 'select parent_page_id from note_pages where id=?1', [id]), 'parent_page_id');
      if (parent === after.pageId) await status(tx, id, readText(await requiredRow(tx, 'select status from note_pages where id=?1', [id]), 'status'), null);
      continue;
    }
    const tree: string[] = []; await graph(tx, id, after.pageId, 0, new Set(), tree);
    for (const child of tree) if (!next.has(child) && !await heldElsewhere(tx, after.pageId, child)) await status(tx, child, 'trashed', undefined);
  }
}
