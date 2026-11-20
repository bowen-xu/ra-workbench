// Original core/notes/metadata_batch.rs. Ownership components retain group CAS and one receipt transaction.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import {NotePageSerde, type NotePage} from './model.mts';
import {pageFrom, syncChildPageBlock, touchParents} from './page-repository.mts';
import {listFrom} from './favorites.mts';
import {capture, HistorySerde, type History} from './metadata-history.mts';
import {detach, synchronizeBaselines} from './page-entries.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {deferredTransaction} from './transaction.mts';
import {readText, readOptionalText, readInteger, readBoolean, type SqlRow} from './sql-values.mts';
export interface BatchItem {readonly id: string; readonly expectedRevision: bigint}
export interface BatchRequest {readonly operationId: string; readonly action: string; readonly items: readonly BatchItem[]}
export interface BatchFailure {readonly id: string; readonly code: string; readonly message: string; readonly currentRevision: bigint | null}
export interface BatchReceipt {readonly operationId: string; readonly succeededIds: readonly string[]; readonly failures: readonly BatchFailure[]; pages: NotePage[]; bodyChangedIds: string[]; readonly favoritePageIds: readonly string[]; readonly history: History | null}
export const BatchItemSerde = defineSerde<BatchItem>({kind: 'struct', denyUnknown: true, fields: {id: {shape: {kind: 'string'}}, expectedRevision: {shape: {kind: 'i64'}}}});
export const BatchRequestSerde = defineSerde<BatchRequest>({kind: 'struct', denyUnknown: true, fields: {
  operationId: {shape: {kind: 'string'}}, action: {shape: {kind: 'string'}}, items: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => BatchItemSerde.shape}}},
}});
const BatchFailureSerde = defineSerde<BatchFailure>({kind: 'struct', denyUnknown: false, fields: {
  id: {shape: {kind: 'string'}}, code: {shape: {kind: 'string'}}, message: {shape: {kind: 'string'}}, currentRevision: {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
}});
export const BatchReceiptSerde = defineSerde<BatchReceipt>({kind: 'struct', denyUnknown: false, fields: {
  operationId: {shape: {kind: 'string'}}, succeededIds: {shape: {kind: 'array', item: {kind: 'string'}}}, failures: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => BatchFailureSerde.shape}}}, pages: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => NotePageSerde.shape}}},
  bodyChangedIds: {shape: {kind: 'array', item: {kind: 'string'}}}, favoritePageIds: {shape: {kind: 'array', item: {kind: 'string'}}}, history: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => HistorySerde.shape}}, skipNone: true},
}});
interface Metadata {readonly parent: string | null; readonly revision: bigint; readonly status: string; readonly favorite: boolean; readonly dependent: boolean}
const sorted = (values: Iterable<string>): string[] => [...values].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
function root(parents: number[], index: number): number {for(;;){const parent=parents[index];if(parent===undefined)throw new Error('metadata ownership index missing');if(parent===index)return index;const ancestor=parents[parent];if(ancestor===undefined)throw new Error('metadata ownership ancestor missing');parents[index]=ancestor;index=ancestor;}}
function failure(id: string, code: string, message: string, currentRevision: bigint | null = null): BatchFailure {return {id, code, message, currentRevision};}
export function encode<T>(serde: {encode(value: T): Uint8Array}, value: T): string {try {return new TextDecoder().decode(serde.encode(value));} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}}
export function decodeReceipt(raw: string): BatchReceipt {try {return BatchReceiptSerde.decode(new TextEncoder().encode(raw));} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}}
export async function applyFrom(connection: Connection, request: BatchRequest): Promise<BatchReceipt> {return deferredTransaction(connection, tx => applyIn(tx, request, true));}
export async function applyIn(tx: Connection, request: BatchRequest, cascadeOwnership: boolean): Promise<BatchReceipt> {
  if (request.operationId === '' || Buffer.byteLength(request.operationId) > 128 || request.items.length > 10000
    || !['trash', 'restore', 'archive', 'favorite', 'unfavorite'].includes(request.action)
    || request.items.some(item => item.id === '' || item.expectedRevision < 0n) || new Set(request.items.map(item => item.id)).size !== request.items.length) throw new NotesError('InvalidInput', '批量笔记请求无效');
  const encoded = encode(BatchRequestSerde, request), prior = await tx.get('select request_json,receipt_json from note_metadata_batch_receipts where operation_id=?1', [request.operationId]) as SqlRow | undefined;
  if (prior !== undefined) {if (readText(prior, 'request_json') !== encoded) throw new NotesError('InvalidInput', '操作 ID 已用于不同请求'); return decodeReceipt(readText(prior, 'receipt_json'));}
  const rows = await tx.all(`select p.id,p.parent_page_id,p.revision,p.status,p.is_favorite,
      exists(select 1 from reading_note_sources s where s.page_id=p.id and
        (s.note_type='highlight' or (s.note_type='annotation' and trim(s.quote_exact)<>''))) as dependent from note_pages p`, []) as SqlRow[];
  const metadata = new Map<string, Metadata>(rows.map(row => [readText(row, 'id'), {parent: readOptionalText(row, 'parent_page_id'), revision: readInteger(row, 'revision'), status: readText(row, 'status'), favorite: readBoolean(row, 'is_favorite'), dependent: readBoolean(row, 'dependent')}]));
  const children = new Map<string, string[]>();
  for (const [id, page] of metadata) if (page.parent !== null) {const values = children.get(page.parent) ?? []; values.push(id); children.set(page.parent, values);}
  const cascade = cascadeOwnership && ['trash', 'restore'].includes(request.action), favorite = ['favorite', 'unfavorite'].includes(request.action);
  const parents = request.items.map((_, index) => index), owner = new Map<string, number>(), impacts: Set<string>[] = [];
  for (const [index, item] of request.items.entries()) {
    const ids = new Set<string>(), pending = [item.id];
    while (pending.length > 0) {const id = pending.pop()!; if (ids.has(id)) continue; ids.add(id); if (cascade) pending.push(...children.get(id) ?? []);}
    for (const id of sorted(ids)) {const previous = owner.get(id); owner.set(id, index); if (previous !== undefined) parents[root(parents, index)] = root(parents, previous);}
    impacts.push(ids);
  }
  const failures = new Map<string, BatchFailure>(), blocked = new Set<number>();
  for (const [index, item] of request.items.entries()) {
    const page = metadata.get(item.id);
    const error = page === undefined ? failure(item.id, 'not_found', '找不到笔记')
      : page.revision !== item.expectedRevision ? failure(item.id, 'revision_conflict', '笔记已更新', page.revision)
      : favorite && (page.dependent || page.status !== 'active') ? failure(item.id, 'invalid_input', '只能调整活动独立笔记的收藏')
      : request.action !== 'restore' && page.status === 'trashed' ? failure(item.id, 'invalid_input', '请先恢复回收站中的笔记') : null;
    if (error !== null) {failures.set(item.id, error); blocked.add(root(parents, index));}
  }
  const succeededIds: string[] = [], affected = new Set<string>();
  for (const [index, item] of request.items.entries()) {
    if (blocked.has(root(parents, index))) {if (!failures.has(item.id)) failures.set(item.id, failure(item.id, 'revision_conflict', '同一归属组有未完成项，请刷新后重试'));}
    else {succeededIds.push(item.id);const ids=impacts[index];if(ids===undefined)throw new Error('metadata ownership group missing');for (const id of ids) affected.add(id);}
  }
  const status = request.action === 'trash' ? 'trashed' : request.action === 'archive' ? 'archived' : 'active', changed = new Set<string>();
  const updates = favorite ? request.items.filter(item => affected.has(item.id)).map(item => item.id) : sorted(affected);
  for (const id of updates) {
    const page = metadata.get(id)!;
    if (favorite) {const value = request.action === 'favorite'; if (page.favorite === value) continue; await tx.run('update note_pages set is_favorite=?2,revision=revision+1 where id=?1', [id, value]);}
    else {if (page.status === status) continue; await tx.run(`update note_pages set status=?2, trashed_at=case when ?2='trashed' then strftime('%Y-%m-%dT%H:%M:%fZ','now') else null end,
        revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1`, [id, status]);}
    changed.add(id);
  }
  const targets = new Set(sorted(changed)), trashed = request.action === 'trash' ? new Set(targets) : new Set<string>();
  const history = trashed.size === 0 ? null : await capture(tx, trashed, [...targets].map(id => [id, metadata.get(id)!.status] as const));
  const bodyChanged = new Set<string>();
  if (!favorite) for (const id of sorted(changed)) if (metadata.get(id)!.parent !== null) for (const parent of await syncChildPageBlock(tx, id)) bodyChanged.add(parent);
  const detached = await detach(tx, trashed); for (const id of detached) bodyChanged.add(id);
  await touchParents(tx, new Set([...bodyChanged].filter(id => !changed.has(id) && !detached.has(id))));
  await synchronizeBaselines(tx, bodyChanged, targets, trashed);
  const pages: NotePage[] = []; for (const id of sorted(new Set([...changed, ...bodyChanged]))) pages.push(await pageFrom(tx, id));
  const receipt: BatchReceipt = {operationId: request.operationId, succeededIds, failures: sorted(failures.keys()).map(id => failures.get(id)!), pages, bodyChangedIds: sorted(bodyChanged), favoritePageIds: await listFrom(tx), history};
  await tx.run(`insert into note_metadata_batch_receipts(operation_id,request_json,receipt_json,created_at)
      values(?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`, [request.operationId, encoded, encode(BatchReceiptSerde, receipt)]);
  return receipt;
}
export function applyNoteMetadataBatch(store: AppStore, request: BatchRequest): Promise<BatchReceipt> {return command(() => store.query(db => applyFrom(db, request)));}
export function listNotePageMetadata(store: AppStore, ids: readonly string[]): Promise<NotePage[]> {
  return command(async () => {
    if (ids.length > 10000) throw new NotesError('InvalidInput', '元数据请求过大');
    return store.query(async connection => {const pages: NotePage[] = []; for (const id of sorted(new Set(ids))) {try {pages.push(await pageFrom(connection, id));} catch (cause) {if (!(cause instanceof NotesError) || cause.kind !== 'NotFound') throw cause;}} return pages;});
  });
}
