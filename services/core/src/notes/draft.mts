// Original core/notes/draft.rs. Page, HBS, source navigation and receipt share one transaction.
import {createHash} from 'node:crypto';
import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import {CommitSerde, type Commit} from '../hbs-storage.mts';
import {NoteDocumentSerde, NoteDocumentSaveRequestSerde, NoteDocumentSnapshotSerde, type NoteDocumentSaveRequest} from './model.mts';
import {validateDocument} from './document-validation.mts';
import {createPageWithPaperIn} from './page-creation.mts';
import {commit} from './hbs.mts';
import {read} from './text-change-set.mts';
import {checkNavigation, synchronizeNavigation} from '../agent/text-tools/note-review/index.mts';
import {loadDocumentFrom, savePreservingIn} from './document-repository.mts';
import {deferredTransaction} from './transaction.mts';
import {jsonParse, jsonString, jsonField, readText, readBoolean, requiredRow, type SqlRow} from './sql-values.mts';
export interface DraftCommit {readonly commit: Commit; readonly favorite: boolean; readonly source: NoteDocumentSaveRequest | null}
export const DraftCommitSerde = defineSerde<DraftCommit>({kind: 'struct', denyUnknown: true, fields: {
  commit: {shape: {kind: 'ref', resolve: () => CommitSerde.shape}}, favorite: {shape: {kind: 'bool'}},
  source: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => NoteDocumentSaveRequestSerde.shape}}, skipNone: true},
}});
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
function encode(request: DraftCommit): Uint8Array {
  DraftCommitSerde.encode(request);
  return new TextEncoder().encode(`{"commit":${text(CommitSerde.encode(request.commit))},"favorite":${request.favorite}${request.source === null ? '' : `,"source":${text(NoteDocumentSaveRequestSerde.encode(request.source))}`}}`);
}
export async function publish(db: Connection, id: string, request: DraftCommit): Promise<JsonValue> {
  if (id === '' || Buffer.byteLength(id) > 500 || request.commit.id === '' || Buffer.byteLength(request.commit.id) > 256 || request.commit.expectedVersion < 0n) throw new Error('MODEL_INVALID_REQUEST：新建页面身份或版本无效');
  const bytes = encode(request); if (bytes.length > 64 * 1024 * 1024) throw new Error('MODEL_REQUEST_TOO_LARGE：新建页面超过容量限制');
  const creation = createHash('sha256').update(bytes).digest('hex'), fingerprint = createHash('sha256').update(CommitSerde.encode(request.commit)).digest('hex');
  return deferredTransaction(db, async tx => {
    const prior = await tx.get("select fingerprint,result_json from hbs_commit_receipts where kind='note' and resource_id=?1 and request_id=?2", [id, request.commit.id]) as SqlRow | undefined;
    if (prior !== undefined) {
      const result = jsonParse(readText(prior, 'result_json'));
      if (readText(prior, 'fingerprint') !== fingerprint || jsonField(result, 'creationFingerprint') !== creation) throw new Error('MODEL_REQUEST_ID_REUSED：新建页面请求不能更改内容');
      return result;
    }
    if (readBoolean(await requiredRow(tx, 'select exists(select 1 from note_pages where id=?1) as value', [id]), 'value')) throw new Error('MODEL_INVALID_RESOURCE：页面身份已存在，新建操作未覆盖原页面');
    let document;
    try {document = NoteDocumentSerde.decode(new TextEncoder().encode(jsonString(request.commit.saved)));} catch (cause) {throw new Error(`MODEL_INVALID_DOCUMENT：${String(cause)}`);}
    if (document.pageId !== id) throw new Error('MODEL_INVALID_DOCUMENT：新建页面身份不匹配');
    try {validateDocument(document);} catch (cause) {throw new Error(`MODEL_INVALID_DOCUMENT：${String(cause)}`);}
    const title = document.title !== null && document.title.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') !== '' ? document.title : '无标题';
    try {await createPageWithPaperIn(tx, {title, parentPageId: null, parentBlockPosition: null}, null, id);} catch (cause) {throw new Error(`MODEL_INVALID_DOCUMENT：${String(cause)}`);}
    await tx.run('update note_pages set revision=?2,is_favorite=?3 where id=?1', [id, request.commit.expectedVersion, request.favorite]);
    const snapshot = await commit(tx, id, request.commit.expectedVersion, request.commit.saved, request.commit.baseline);
    let source: JsonValue = null;
    if (request.source !== null) {
      if (request.source.document.pageId === id) throw new Error('MODEL_INVALID_DOCUMENT：新页面不能链接到自身来源');
      const sourceId = request.source.document.pageId;
      let before;
      try {before = await read(tx, sourceId);} catch (cause) {throw new Error(`MODEL_SOURCE_SAVE_FAILED：${String(cause)}`);}
      if (before.status !== 'active') throw new Error('MODEL_SOURCE_SAVE_FAILED：来源页面不是活动笔记');
      try {await checkNavigation(tx, before); await savePreservingIn(tx, request.source, before.document);} catch (cause) {throw new Error(`MODEL_SOURCE_SAVE_FAILED：${String(cause)}`);}
      const after = await read(tx, sourceId); await synchronizeNavigation(tx, before, after);
      source = writeShape(NoteDocumentSnapshotSerde.shape, await loadDocumentFrom(tx, sourceId));
    }
    const page = writeShape(NoteDocumentSnapshotSerde.shape, await loadDocumentFrom(tx, id));
    const result: JsonValue = {type: 'receipt', requestId: request.commit.id, snapshot, page, source, creationFingerprint: creation};
    await tx.run("insert into hbs_commit_receipts(kind,resource_id,request_id,fingerprint,result_json) values('note',?1,?2,?3,?4)", [id, request.commit.id, fingerprint, jsonString(result)]);
    return result;
  });
}
export async function publishNoteDraft(store: AppStore, resourceId: string, request: DraftCommit): Promise<JsonValue> {
  return store.blocking(owner => owner.query(db => publish(db, resourceId, request)));
}
