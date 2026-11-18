// Original core/notes/hbs.rs, c54f796: independent accepted baseline in the same note transaction.
import {readShape, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {NoteDocument} from './model.mts';
import {NoteDocumentSerde} from './model.mts';
import {loadDocumentFrom, savePreservingIn} from './document-repository.mts';
import {NotesError} from './error.mts';
import {validateDocument} from './document-validation.mts';
import {read as readPageState, type PageState} from './text-change-set.mts';
import {createPageWithPaperIn} from './page-creation.mts';
import {legacyHbsBaseline, synchronizeHbsCommit} from '../agent/text-tools/note-review/index.mts';
import {readText, readBoolean, requiredRow, jsonParse, jsonValueEqual, type SqlRow} from './sql-values.mts';
import {deferredTransaction} from './transaction.mts';
function storageError(cause: unknown): Error {
  const error = cause instanceof NotesError ? cause : cause instanceof Error ? NotesError.fromDatabase(cause) : new NotesError('Database', String(cause));
  const code = error.kind === 'NotFound' ? 'MODEL_NOT_FOUND' : error.kind === 'RevisionConflict' ? 'MODEL_VERSION_CONFLICT'
    : error.kind === 'InvalidInput' ? 'MODEL_INVALID_DOCUMENT' : 'MODEL_STORAGE_ERROR';
  return new Error(`${code}：${error.message}`, {cause: error});
}
function documentValue(document: NoteDocument): JsonValue {return writeShape(NoteDocumentSerde.shape, document);}
function documentString(document: NoteDocument): string {return new TextDecoder().decode(NoteDocumentSerde.encode(document));}
export async function read(db: Connection, id: string): Promise<JsonValue> {
  let current; try {current = await loadDocumentFrom(db, id);} catch (cause) {throw storageError(cause);}
  const row = await db.get('select baseline_json from hbs_note_baselines where page_id=?1', [id]) as SqlRow | undefined;
  const stored = row === undefined ? null : NoteDocumentSerde.decode(new TextEncoder().encode(readText(row, 'baseline_json')));
  const legacy = stored === null || stored.title === null ? await legacyHbsBaseline(db, id) : null;
  let baseline = stored ?? structuredClone(legacy ?? current.document);
  if (baseline.title === null) baseline = {...baseline, title: legacy?.title ?? current.page.title};
  return {version: current.page.revision, saved: documentValue(current.document), baseline: documentValue(baseline)};
}
export async function commit(tx: Connection, id: string, expected: bigint, savedValue: JsonValue, baselineValue: JsonValue): Promise<JsonValue> {
  let saved: NoteDocument, baseline: NoteDocument;
  try {saved = readShape(NoteDocumentSerde.shape, savedValue) as NoteDocument; baseline = readShape(NoteDocumentSerde.shape, baselineValue) as NoteDocument;}
  catch (cause) {throw new Error(`MODEL_INVALID_DOCUMENT：${cause instanceof Error ? cause.message : String(cause)}`, {cause});}
  if (saved.pageId !== id || baseline.pageId !== id) throw new Error('MODEL_INVALID_DOCUMENT：页面身份不能改变');
  try {validateDocument(baseline);} catch (cause) {throw new Error(`MODEL_INVALID_DOCUMENT：${cause instanceof Error ? cause.message : String(cause)}`, {cause});}
  let current; try {current = await loadDocumentFrom(tx, id);} catch (cause) {throw storageError(cause);}
  if (saved.title === null) saved = {...saved, title: current.document.title};
  if (baseline.title === null) {
    const existing = await read(tx, id) as {baseline: {title?: JsonValue}};
    baseline = {...baseline, title: typeof existing.baseline.title === 'string' ? existing.baseline.title : null};
  }
  if (current.page.status !== 'active') throw new Error('MODEL_RESOURCE_INACTIVE：非活动笔记不能提交正文或审阅决定');
  let before: PageState; try {before = await readPageState(tx, id);} catch (cause) {throw storageError(cause);}
  if (current.page.revision !== expected) throw new Error('MODEL_VERSION_CONFLICT：笔记已更新');
  if (!jsonValueEqual(documentValue(current.document), documentValue(saved))) {
    try {await savePreservingIn(tx, {document: saved, expectedRevision: expected, saveReason: 'manual'}, current.document);} catch (cause) {throw storageError(cause);}
  } else await tx.run("update note_pages set revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1 and revision=?2", [id, expected]);
  await storeBaseline(tx, id, baseline);
  let after: PageState; try {after = await readPageState(tx, id);} catch (cause) {throw storageError(cause);}
  await synchronizeHbsCommit(tx, before, after, baseline); return read(tx, id);
}
export async function storeBaseline(db: Connection, id: string, baseline: NoteDocument): Promise<void> {
  const raw = documentString(baseline);
  await db.run('insert into hbs_note_baselines(page_id,baseline_json) values(?1,?2) on conflict(page_id) do update set baseline_json=excluded.baseline_json', [id, raw]);
  await db.run('delete from hbs_note_baseline_assets where page_id=?1', [id]);
  await db.run("insert into hbs_note_baseline_assets(page_id,content_sha256) select ?1,cast(value as text) from json_tree(?2) where key='assetId' group by value", [id, raw]);
}
async function initialized(db: Connection): Promise<boolean> {
  return readBoolean(await requiredRow(db, "select exists(select 1 from sqlite_master where type='table' and name='hbs_note_baselines') as value", []), 'value');
}
/** Explicit metadata rename changes only this baseline field, retaining body candidates. */
export async function synchronizeTitle(db: Connection, id: string, title: string): Promise<void> {
  if (!await initialized(db)) return;
  const snapshot = await read(db, id) as {baseline: JsonValue};
  const baseline = readShape(NoteDocumentSerde.shape, snapshot.baseline) as NoteDocument; await storeBaseline(db, id, {...baseline, title});
}
export async function synchronizeBaselineIfInitialized(db: Connection, id: string, baseline: NoteDocument): Promise<void> {
  if (await initialized(db)) await storeBaseline(db, id, baseline);
}
export async function synchronizeNavigationIfSettled(db: Connection, before: PageState, after: PageState): Promise<void> {
  if (!await initialized(db)) return;
  const row = await db.get('select baseline_json from hbs_note_baselines where page_id=?1', [before.pageId]) as SqlRow | undefined;
  const baseline = row === undefined ? null : jsonParse(readText(row, 'baseline_json'));
  const beforeDocument = before.document.title === null ? {...before.document, title: before.title} : before.document;
  if (baseline === null || jsonValueEqual(baseline, documentValue(beforeDocument))) {
    const document = after.document.title === null ? {...after.document, title: beforeDocument.title} : after.document; await storeBaseline(db, after.pageId, document);
  }
}
/** Original test/development-data seed, never a production implicit write on read. */
export async function seed(db: Connection, id: string, document: NoteDocument): Promise<JsonValue> {
  try {return await read(db, id);} catch { /* Same original if-let-Ok seed boundary. */ }
  return deferredTransaction(db, async tx => {
    await createPageWithPaperIn(tx, {title: 'HBS 结构笔记（合成数据）', parentPageId: null, parentBlockPosition: null}, null, id);
    const value = documentValue({...document, pageId: id}); return commit(tx, id, 0n, value, value);
  });
}
