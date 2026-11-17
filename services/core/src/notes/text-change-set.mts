// Original text_change_set.rs: validate all snapshots, then atomically apply page/body/lifecycle changes.
import {randomUUID} from 'node:crypto';
import {defineSerde, readShape, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import type {NoteDocument, NoteDocumentBlock} from './model.mts';
import {NoteDocumentSerde, validateStatus, validateTitle} from './model.mts';
import {NotesError} from './error.mts';
import {loadDocumentValue, savePreservingIn} from './document-repository.mts';
import {replaceRevisionAssets} from './revision-assets.mts';
import {createPageWithPaperIn} from './page-creation.mts';
import {validatePreserving} from './document-validation.mts';
import {readText, readOptionalText, readInteger, readBoolean, requiredRow, jsonValueEqual} from './sql-values.mts';
export interface PageState {readonly pageId: string; readonly title: string; readonly parentId: string | null; readonly position: bigint;
  readonly revision: bigint; readonly status: string; readonly document: NoteDocument}
const PageStateWireSerde = defineSerde<PageState>({kind: 'struct', denyUnknown: true, fields: {
  pageId: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}}, parentId: {shape: {kind: 'option', item: {kind: 'string'}}},
  position: {shape: {kind: 'i64'}}, revision: {shape: {kind: 'i64'}}, status: {shape: {kind: 'string'}}, document: {shape: NoteDocumentSerde.shape},
}});
export const PageStateSerde = defineSerde<PageState>({kind: 'transform', shape: PageStateWireSerde.shape,
  decode: value => {const state = value as PageState; return {...state, document: state.document.title === null ? {...state.document, title: state.title} : state.document};},
  encode: value => value});
export interface PageChange {readonly before: PageState | null; readonly after: PageState | null}
export interface PageChange {readonly before: PageState | null; readonly after: PageState | null}
const PageStateWireSerde = defineSerde<PageState>({kind: 'struct', denyUnknown: true, fields: {
  pageId: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}}, parentId: {shape: {kind: 'option', item: {kind: 'string'}}},
  position: {shape: {kind: 'i64'}}, revision: {shape: {kind: 'i64'}}, status: {shape: {kind: 'string'}}, document: {shape: NoteDocumentSerde.shape}}});
/** Original from=PageStateWire upgrades old body-only proposals once, without a second model. */
export const PageStateSerde = defineSerde<PageState>({kind: 'validated', shape: PageStateWireSerde.shape, validate: value => {
  const state = value as PageState; if (state.document.title === null) (state as {document: NoteDocument}).document = {...state.document, title: state.title};
}});
export async function read(db: Connection, page: string): Promise<PageState> {
  const budget = await requiredRow(db, "select count(*) as count,coalesce(sum(length(cast(props_json as blob))+length(cast(content_json as blob))),0) as bytes,coalesce(sum(case when json_valid(props_json)=0 or json_valid(content_json)=0 or schema_version<>1 then 1 else 0 end),0) as invalid from note_blocks where page_id=?1 and scope_kind='page' and status='active'", [page]);
  const count = readInteger(budget, 'count');
  if (count > 20_000n || readInteger(budget, 'bytes') > 8n * 1024n * 1024n || readInteger(budget, 'invalid') !== 0n) throw new NotesError('InvalidInput', 'note snapshot is damaged or exceeds limits');
  const row = await requiredRow(db, 'select title,parent_page_id,position,revision,status from note_pages where id=?1', [page]);
  const reachable = readInteger(await requiredRow(db, "with recursive tree(id,depth) as(select id,1 from note_blocks where page_id=?1 and scope_kind='page' and status='active' and parent_block_id is null union all select b.id,t.depth+1 from note_blocks b join tree t on b.parent_block_id=t.id where b.page_id=?1 and b.scope_kind='page' and b.status='active' and t.depth<64) select count(*) as value from tree", [page]), 'value');
  if (reachable !== count) throw new NotesError('InvalidInput', 'note snapshot has orphaned or cyclic blocks');
  const document = await loadDocumentValue(db, page);
  try {validatePreserving(document, document);} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
  return {pageId: page, title: readText(row, 'title'), parentId: readOptionalText(row, 'parent_page_id'), position: readInteger(row, 'position'), revision: readInteger(row, 'revision'), status: readText(row, 'status'), document};
}
async function revision(db: Connection, page: string): Promise<bigint> {return readInteger(await requiredRow(db, 'select revision from note_pages where id=?1', [page]), 'revision');}
export async function apply(tx: Connection, changes: readonly PageChange[]): Promise<PageState[]> {
  const mapping: NoteDocument = {title: null, schemaVersion: 1n, pageId: 'group', blocks: changes.flatMap(change => change.before?.document.blocks ?? [])};
  for (const change of changes) {
    if (change.before !== null) {
      const before = change.before, current = await read(tx, before.pageId);
      if (!jsonValueEqual(writeShape(PageStateWireSerde.shape, current), writeShape(PageStateWireSerde.shape, before))) throw new NotesError('RevisionConflict', await revision(tx, before.pageId));
      await tx.run("insert or ignore into note_revisions(id,page_id,page_revision,schema_version,document_json,reason,created_at) values(?1,?2,?3,1,?4,'structure',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        [randomUUID(), before.pageId, before.revision, new TextDecoder().decode(NoteDocumentSerde.encode(before.document))]);
      const id = readText(await requiredRow(tx, 'select id from note_revisions where page_id=?1 and page_revision=?2', [before.pageId, before.revision]), 'id');
      await replaceRevisionAssets(tx, id, before.document);
    } else if (change.after !== null && readBoolean(await requiredRow(tx, 'select exists(select 1 from note_pages where id=?1) as value', [change.after.pageId]), 'value')) throw new NotesError('InvalidInput', '新建页面身份已存在');
  }
  const pending = changes.filter(change => change.before === null).flatMap(change => change.after === null ? [] : [change.after]);
  while (pending.length !== 0) {
    const index = pending.findIndex(page => page.parentId === null || !pending.some(candidate => candidate.pageId === page.parentId));
    if (index < 0) throw new NotesError('InvalidInput', '页面树不能形成环路'); const page = pending.splice(index, 1)[0]; if (page === undefined) throw new Error('pending page');
    await createPageWithPaperIn(tx, {title: page.title, parentPageId: page.parentId, parentBlockPosition: null}, null, page.pageId);
  }
  const owners = (blocks: readonly NoteDocumentBlock[], page: string, ids: Map<string, string>): void => {
    for (const block of blocks) {ids.set(block.id, page); owners(block.children, page, ids);}
  };
  const beforeOwners = new Map<string, string>(), afterOwners = new Map<string, string>();
  for (const change of changes) {if (change.before !== null) owners(change.before.document.blocks, change.before.pageId, beforeOwners); if (change.after !== null) owners(change.after.document.blocks, change.after.pageId, afterOwners);}
  for (const [block, page] of [...afterOwners].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const original = beforeOwners.get(block); if (original !== undefined && original !== page) await tx.run("update note_links set source_page_id=?1 where source_page_id=?2 and coalesce(source_block_id,'')=?3", [page, original, block]);
  }
  for (const change of changes) {
    const after = change.after, before = change.before; if (after === null || before === null) continue;
    if (before.parentId !== after.parentId || before.position !== after.position) await tx.run("update note_pages set parent_page_id=?2,position=?3,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1", [after.pageId, after.parentId, after.position]);
    if (before.status !== after.status) await status(tx, after.pageId, after.status);
    if (before.title !== after.title) await tx.run("update note_pages set title=?2,document_title=?2,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1", [after.pageId, after.title]);
  }
  for (const change of changes) if (change.after === null && change.before !== null && (await read(tx, change.before.pageId)).status !== 'trashed') await status(tx, change.before.pageId, 'trashed');
  for (const change of changes) if (change.after !== null) {
    const after = change.after; let document = structuredClone(after.document);
    const renamed = change.before === null || change.before.title !== after.title;
    if (renamed || document.title !== null && validateTitle(document.title) !== after.title) document = {...document, title: after.title};
    await savePreservingIn(tx, {document, expectedRevision: await revision(tx, after.pageId), saveReason: 'structure'}, mapping);
  }
  const results: PageState[] = []; for (const change of changes) {const page = change.after ?? change.before; if (page !== null) results.push(await read(tx, page.pageId));} return results;
}
async function status(tx: Connection, page: string, value: string): Promise<void> {
  if (!validateStatus(value)) throw new NotesError('InvalidInput', 'Invalid note status');
  await tx.run("update note_pages set status=?2,trashed_at=case when ?2='trashed' then strftime('%Y-%m-%dT%H:%M:%fZ','now') else null end,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=?1", [page, value]);
  await tx.run("update note_blocks set status=?2,trashed_at=case when ?2='trashed' then strftime('%Y-%m-%dT%H:%M:%fZ','now') else null end where block_type='childPage' and json_extract(content_json,'$.targetId')=?1", [page, value]);
  await tx.run("update note_index_state set state='dirty' where id=1", []);
}
