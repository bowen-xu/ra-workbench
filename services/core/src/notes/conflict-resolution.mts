// Original core/notes/conflict_resolution.rs: conflict body, copy, review retirement and receipt.
import {randomUUID} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import {NoteDocumentSerde, NoteDocumentSnapshotSerde, type NoteDocument, type NoteDocumentBlock, type NoteDocumentSnapshot} from './model.mts';
import {loadDocumentFrom, saveDocumentIn} from './document-repository.mts';
import {createPageWithPaperIn} from './page-creation.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {deferredTransaction} from './transaction.mts';
import {readText, readBoolean, requiredRow, type SqlRow} from './sql-values.mts';
export interface Request {readonly requestId: string; readonly document: NoteDocument; readonly expectedRevision: bigint; readonly copy: boolean}
export interface Receipt {readonly original: NoteDocumentSnapshot; readonly copy: NoteDocumentSnapshot | null}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {
  requestId: {shape: {kind: 'uuid'}}, document: {shape: {kind: 'ref', resolve: () => NoteDocumentSerde.shape}}, expectedRevision: {shape: {kind: 'i64'}}, copy: {shape: {kind: 'bool'}},
}});
export const ReceiptSerde = defineSerde<Receipt>({kind: 'struct', denyUnknown: false, fields: {
  original: {shape: {kind: 'ref', resolve: () => NoteDocumentSnapshotSerde.shape}}, copy: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => NoteDocumentSnapshotSerde.shape}}, skipNone: true},
}});
function encode<T>(serde: {encode(value: T): Uint8Array}, value: T): string {
  try {return new TextDecoder().decode(serde.encode(value));} catch (cause) {throw new NotesError('InvalidInput', String(cause));}
}
export async function resolve(connection: Connection, request: Request): Promise<Receipt> {
  if (request.requestId === '00000000-0000-0000-0000-000000000000') throw new NotesError('InvalidInput', '冲突操作 ID 无效');
  return deferredTransaction(connection, async tx => {
    const encoded = encode(RequestSerde, request), previous = await tx.get('select request_json,result_json from note_conflict_resolutions where request_id=?1', [request.requestId]) as SqlRow | undefined;
    if (previous !== undefined) {
      if (readText(previous, 'request_json') !== encoded) throw new NotesError('InvalidInput', '冲突操作 ID 已用于不同内容');
      try {return ReceiptSerde.decode(new TextEncoder().encode(readText(previous, 'result_json')));} catch (cause) {throw new NotesError('InvalidInput', String(cause));}
    }
    const pageId = request.document.pageId, current = await loadDocumentFrom(tx, pageId);
    if (current.page.revision !== request.expectedRevision) throw new NotesError('RevisionConflict', current.page.revision);
    if (readBoolean(await requiredRow(tx, "select exists(select 1 from agent_note_decision_requests r join agent_note_patch_candidates p on p.conversation_id=r.conversation_id where p.page_id=?1 and r.state='running') as value", [pageId]), 'value')) throw new NotesError('InvalidInput', '原审阅操作尚未确认，请先核对原操作');
    let copy: NoteDocumentSnapshot | null = null;
    if (request.copy) {
      const id = await createPageWithPaperIn(tx, {title: `${[...current.page.title].slice(0, 230).join('')}（冲突副本）`, parentPageId: null, parentBlockPosition: null}, null, null);
      const document = {...structuredClone(request.document), pageId: id, title: null, blocks: remap(request.document.blocks)};
      copy = await saveDocumentIn(tx, {document, expectedRevision: 0n, saveReason: 'structure'});
    }
    const original = await saveDocumentIn(tx, {document: request.copy ? current.document : request.document, expectedRevision: request.expectedRevision, saveReason: 'manual'});
    await retireReviews(tx, pageId);
    const receipt: Receipt = {original, copy};
    await tx.run('insert into note_conflict_resolutions(request_id,page_id,request_json,result_json) values(?1,?2,?3,?4)', [request.requestId, pageId, encoded, encode(ReceiptSerde, receipt)]);
    return receipt;
  });
}
export async function retireReviews(tx: Connection, pageId: string): Promise<void> {
  await tx.run("update agent_note_patch_candidates set generation=generation+1 where (conversation_id,proposal_id) in (select conversation_id,proposal_id from agent_note_patch_candidates where page_id=?1 and state in ('pending','accepted'))", [pageId]);
  await tx.run("update agent_note_patch_candidates set state='rejected' where page_id=?1 and state in ('pending','accepted')", [pageId]);
}
function remap(blocks: readonly NoteDocumentBlock[]): NoteDocumentBlock[] {return blocks.map(block => ({...structuredClone(block), id: randomUUID(), type: block.type === 'childPage' ? 'researchObjectReference' : block.type, children: remap(block.children)}));}
export function resolveNoteConflict(store: AppStore, request: Request): Promise<Receipt> {return command(() => store.query(db => resolve(db, request)));}
export function loadNoteRevision(store: AppStore, pageId: string, revisionId: string): Promise<NoteDocument> {return command(() => store.query(db => revision(db, pageId, revisionId)));}
export async function revision(db: Connection, pageId: string, revisionId: string): Promise<NoteDocument> {
  const row = await db.get('select document_json from note_revisions where page_id=?1 and id=?2', [pageId, revisionId]) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound');
  try {return NoteDocumentSerde.decode(new TextEncoder().encode(readText(row, 'document_json')));} catch (cause) {throw new NotesError('InvalidInput', String(cause));}
}
