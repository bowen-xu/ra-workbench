// Original core/notes/metadata_history.rs. Undo/redo uses current revisions and stable entrance history.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import {applyIn, BatchItemSerde, BatchReceiptSerde, decodeReceipt, encode, type BatchItem, type BatchReceipt} from './metadata-batch.mts';
import {captureSources, restoreSources, EntriesSerde, type Entries} from './metadata-entry-history.mts';
import {pageFrom, syncChildPageBlock} from './page-repository.mts';
import {synchronizeBaselines} from './page-entries.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {deferredTransaction} from './transaction.mts';
import {readText, requiredRow, type SqlRow} from './sql-values.mts';
export interface Status {readonly id: string; readonly status: string}
export interface History {readonly statuses: readonly Status[]; readonly entries: readonly Entries[]}
export interface ReplayRequest {readonly operationId: string; readonly sourceOperationId: string; readonly direction: string; readonly items: readonly BatchItem[]}
const StatusSerde = defineSerde<Status>({kind: 'struct', denyUnknown: false, fields: {id: {shape: {kind: 'string'}}, status: {shape: {kind: 'string'}}}});
export const HistorySerde = defineSerde<History>({kind: 'struct', denyUnknown: false, fields: {
  statuses: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => StatusSerde.shape}}}, entries: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => EntriesSerde.shape}}},
}});
export const ReplayRequestSerde = defineSerde<ReplayRequest>({kind: 'struct', denyUnknown: true, fields: {
  operationId: {shape: {kind: 'string'}}, sourceOperationId: {shape: {kind: 'string'}}, direction: {shape: {kind: 'string'}}, items: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => BatchItemSerde.shape}}},
}});
export async function capture(tx: Connection, targets: ReadonlySet<string>, statuses: readonly (readonly [string, string])[]): Promise<History> {
  return {statuses: statuses.map(([id, status]) => ({id, status})), entries: await captureSources(tx, targets)};
}
export async function replayFrom(connection: Connection, request: ReplayRequest): Promise<BatchReceipt> {
  if (!['undo', 'redo'].includes(request.direction) || request.operationId === '' || Buffer.byteLength(request.operationId) > 128 || request.operationId === request.sourceOperationId) throw new NotesError('InvalidInput', 'note_history_invalid: 无效的撤销请求');
  const encoded = encode(ReplayRequestSerde, request);
  return deferredTransaction(connection, async tx => {
    const prior = await tx.get('select request_json,receipt_json from note_metadata_batch_receipts where operation_id=?1', [request.operationId]) as SqlRow | undefined;
    if (prior !== undefined) {if (readText(prior, 'request_json') !== encoded) throw new NotesError('InvalidInput', '操作 ID 已用于不同请求'); return decodeReceipt(readText(prior, 'receipt_json'));}
    const original = decodeReceipt(readText(await requiredRow(tx, 'select receipt_json from note_metadata_batch_receipts where operation_id=?1', [request.sourceOperationId]), 'receipt_json'));
    const history = original.history; if (history === null) throw new NotesError('InvalidInput', 'note_history_unavailable: 原操作不可撤销');
    if (request.items.length !== history.statuses.length || history.statuses.some(old => !request.items.some(item => item.id === old.id))) throw new NotesError('InvalidInput', 'note_history_changed: 撤销范围已变化');
    for (const old of history.statuses) {
      const current = await pageFrom(tx, old.id), item = request.items.find(item => item.id === old.id);
      if (item !== undefined && item.expectedRevision !== current.revision) throw new NotesError('RevisionConflict', current.revision);
      const expected = request.direction === 'undo' ? 'trashed' : old.status;
      if (current.status !== expected) throw new NotesError('InvalidInput', 'note_history_changed: 笔记状态已变化');
    }
    if (request.direction === 'redo') {
      const rows = await tx.all("select id,parent_page_id from note_pages where status<>'trashed' and parent_page_id is not null", []) as SqlRow[];
      for (const row of rows) if (history.statuses.some(old => old.id === readText(row, 'parent_page_id')) && !history.statuses.some(old => old.id === readText(row, 'id'))) throw new NotesError('InvalidInput', 'note_history_changed: 笔记新增了子页面');
    }
    const receipt = await applyIn(tx, {operationId: request.operationId, action: request.direction === 'undo' ? 'restore' : 'trash', items: request.items}, false);
    if (receipt.failures.length !== 0) throw new NotesError('InvalidInput', 'note_history_changed: 笔记修订已变化');
    if (request.direction === 'undo') {
      for (const old of history.statuses) if (old.status !== 'active') {await tx.run('update note_pages set status=?2 where id=?1', [old.id, old.status]); receipt.bodyChangedIds.push(...await syncChildPageBlock(tx, old.id));}
      receipt.bodyChangedIds.push(...await restoreSources(tx, history.entries));
      receipt.bodyChangedIds = [...new Set(receipt.bodyChangedIds)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      await synchronizeBaselines(tx, new Set(receipt.bodyChangedIds), new Set(history.statuses.map(old => old.id)), new Set());
      const ids = new Set([...receipt.pages.map(page => page.id), ...receipt.bodyChangedIds]); receipt.pages = [];
      for (const id of ids) receipt.pages.push(await pageFrom(tx, id));
    }
    await tx.run('update note_metadata_batch_receipts set request_json=?2,receipt_json=?3 where operation_id=?1', [request.operationId, encoded, encode(BatchReceiptSerde, receipt)]);
    return receipt;
  });
}
export function replayNoteMetadataBatch(store: AppStore, request: ReplayRequest): Promise<BatchReceipt> {return command(() => store.query(db => replayFrom(db, request)));}
