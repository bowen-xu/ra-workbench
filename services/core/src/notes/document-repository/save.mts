// Original document_repository/save.rs: one owner commits/rolls back the complete save unit.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../../storage/connection.mts';
import type {NoteDocument, NoteDocumentSaveRequest, NoteDocumentSnapshot} from '../model.mts';
import {NoteDocumentSerde, validateTitle} from '../model.mts';
import {validateDocument, validatePreserving} from '../document-validation.mts';
import {NotesError} from '../error.mts';
import {loadDocumentFrom, loadDocumentValue, childPageTargets, writeBlocks} from '../document-repository.mts';
import {replaceSemanticLinks} from './links.mts';
import {syncChildPageBlock, touchParents} from '../page-repository.mts';
import {replaceRevisionAssets} from '../revision-assets.mts';
import {reconcile} from '../page-entry-lifecycle.mts';
import {readText, readInteger, readBoolean, requiredRow, type SqlRow} from '../sql-values.mts';
import {deferredTransaction} from '../transaction.mts';
export async function saveDocumentFrom(connection: Connection, request: NoteDocumentSaveRequest): Promise<NoteDocumentSnapshot> {
  return deferredTransaction(connection, transaction => saveDocumentIn(transaction, request));
}
function validate(operation: () => void): void {
  try {operation();} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
}
/** The returned snapshot is provisional until the caller's existing transaction commits. */
export async function saveDocumentIn(transaction: Connection, request: NoteDocumentSaveRequest): Promise<NoteDocumentSnapshot> {
  validate(() => validateDocument(request.document)); return saveCheckedIn(transaction, request);
}
export async function savePreservingIn(transaction: Connection, request: NoteDocumentSaveRequest, before: NoteDocument): Promise<NoteDocumentSnapshot> {
  validate(() => validatePreserving(request.document, before)); return saveCheckedIn(transaction, request);
}
async function saveCheckedIn(transaction: Connection, request: NoteDocumentSaveRequest): Promise<NoteDocumentSnapshot> {
  if (!['autosave', 'manual', 'import', 'restore', 'structure'].includes(request.saveReason)) throw new NotesError('InvalidInput', '保存原因无效');
  const pageId = request.document.pageId, currentDocument = await loadDocumentValue(transaction, pageId), requestedChildPages = childPageTargets(request.document.blocks);
  const requestedChildSet = new Set(requestedChildPages), currentRevision = readInteger(await requiredRow(transaction, 'select revision from note_pages where id = ?1', [pageId]), 'revision');
  if (currentRevision !== request.expectedRevision) throw new NotesError('RevisionConflict', currentRevision);
  await reconcile(transaction, currentDocument, request.document);
  const children = await transaction.all("select id from note_pages where parent_page_id = ?1 and status = 'active'", [pageId]) as SqlRow[];
  const directChildren = new Set(children.map(row => readText(row, 'id')));
  if ([...requestedChildSet].some(target => !directChildren.has(target))) throw new NotesError('InvalidInput', '子页面块必须唯一指向当前页面的活动子页面');
  for (const [position, childId] of requestedChildPages.entries()) await transaction.run(`update note_pages set position = ?2,
             revision = revision + case when position <> ?2 then 1 else 0 end,
             updated_at = case when position <> ?2 then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else updated_at end
             where id = ?1`, [childId, BigInt(position)]);
  const hasRevision = readBoolean(await requiredRow(transaction, 'select exists(select 1 from note_revisions where page_id = ?1) as value', [pageId]), 'value');
  if (request.saveReason !== 'autosave' || currentRevision % 10n === 0n || !hasRevision) {
    const revisionId = randomUUID(); let documentJson: string;
    try {documentJson = new TextDecoder().decode(NoteDocumentSerde.encode(currentDocument));} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
    const inserted = await transaction.run(`insert or ignore into note_revisions
             (id, page_id, page_revision, schema_version, document_json, reason, created_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    [revisionId, pageId, currentRevision, currentDocument.schemaVersion, documentJson, request.saveReason]);
    const storedRevisionId = BigInt(inserted.changes) === 1n ? revisionId
      : readText(await requiredRow(transaction, 'select id from note_revisions where page_id = ?1 and page_revision = ?2', [pageId, currentRevision]), 'id');
    await replaceRevisionAssets(transaction, storedRevisionId, currentDocument);
  }
  const retained = new Set<string>(); await writeBlocks(transaction, pageId, request.document.blocks, null, retained);
  // Remove derived links before ON DELETE SET NULL can collapse source identities.
  await replaceSemanticLinks(transaction, pageId, request.document.blocks);
  const existing = await transaction.all('select id, block_type from note_blocks where page_id = ?1', [pageId]) as SqlRow[];
  for (const row of existing) {
    const id = readText(row, 'id'); if (retained.has(id)) continue;
    if (readText(row, 'block_type') === 'childPage') await transaction.run(`update note_blocks set status = 'trashed',
                     trashed_at = coalesce(trashed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1 and page_id = ?2`, [id, pageId]);
    else await transaction.run('delete from note_blocks where id = ?1 and page_id = ?2', [id, pageId]);
  }
  if (request.document.title !== null) {
    const title = request.document.title, label = validateTitle(title); if (label === null) throw new NotesError('InvalidInput', '笔记标题过长');
    await transaction.run('update note_pages set title = ?2, document_title = ?3 where id = ?1', [pageId, label, title]);
    if (currentDocument.title !== title) await touchParents(transaction, await syncChildPageBlock(transaction, pageId));
  }
  await transaction.run(`update note_pages set revision = revision + 1, schema_version = ?2,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [pageId, request.document.schemaVersion]);
  await transaction.run("update note_index_state set state = 'dirty' where id = 1", []);
  return loadDocumentFrom(transaction, pageId);
}
