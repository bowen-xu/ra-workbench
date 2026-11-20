// Original core/notes/metadata_entry_history.rs. Restore entrance deltas without overwriting edited bodies.
import {defineSerde, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import {NoteDocumentSerde, NoteDocumentBlockSerde, type NoteDocument, type NoteDocumentBlock} from './model.mts';
import {loadDocumentValue, loadDocumentFrom, savePreservingIn} from './document-repository.mts';
import {proofs} from './page-entries.mts';
import {storeBaseline} from './hbs.mts';
import {NotesError} from './error.mts';
import {jsonField, jsonText, readText, readBoolean, requiredRow, type SqlRow} from './sql-values.mts';
export interface ChildIdentity {readonly id: string; readonly children: readonly ChildIdentity[]}
export interface Removal {readonly block: NoteDocumentBlock; readonly children: readonly ChildIdentity[] | null; readonly index: bigint; readonly parentId: string | null; readonly previousId: string | null; readonly nextId: string | null}
export interface Entries {readonly pageId: string; readonly saved: readonly Removal[]; readonly baseline: readonly Removal[]}
const ChildIdentitySerde: Serde<ChildIdentity> = defineSerde<ChildIdentity>({kind: 'struct', denyUnknown: false, fields: {
  id: {shape: {kind: 'string'}}, children: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ChildIdentitySerde.shape}}},
}});
const RemovalSerde = defineSerde<Removal>({kind: 'struct', denyUnknown: false, fields: {
  block: {shape: {kind: 'ref', resolve: () => NoteDocumentBlockSerde.shape}}, children: {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'ref', resolve: () => ChildIdentitySerde.shape}}}, skipNone: true}, index: {shape: {kind: 'usize'}},
  parentId: {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}, previousId: {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}, nextId: {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
}});
export const EntriesSerde = defineSerde<Entries>({kind: 'struct', denyUnknown: false, fields: {
  pageId: {shape: {kind: 'string'}}, saved: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => RemovalSerde.shape}}}, baseline: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => RemovalSerde.shape}}},
}});
function childIdentities(blocks: readonly NoteDocumentBlock[]): ChildIdentity[] {return blocks.map(block => ({id: block.id, children: childIdentities(block.children)}));}
function capture(blocks: readonly NoteDocumentBlock[], parent: string | null, targets: ReadonlySet<string>, evidence: ReadonlyMap<string, string>, result: Removal[]): void {
  for (const [index, block] of blocks.entries()) {
    const targetId = jsonText(block.content, 'targetId');
    if (block.type !== 'childPage' && jsonField(block.content, 'kind') === 'reference' && jsonField(block.content, 'targetKind') === 'note_page'
      && targetId !== undefined && targets.has(targetId) && (jsonField(block.props, 'pageEntry') === true || evidence.get(block.id) === targetId)) {
      result.push({block: {...structuredClone(block), children: []}, children: childIdentities(block.children), index: BigInt(index), parentId: parent, previousId: blocks[index - 1]?.id ?? null, nextId: blocks[index + 1]?.id ?? null});
    }
    capture(block.children, block.id, targets, evidence, result);
  }
}
function decodeDocument(raw: string): NoteDocument {
  try {return NoteDocumentSerde.decode(new TextEncoder().encode(raw));} catch (cause) {throw new NotesError('InvalidInput', `note_history_invalid: ${cause instanceof Error ? cause.message : String(cause)}`);}
}
export async function captureSources(tx: Connection, targets: ReadonlySet<string>): Promise<Entries[]> {
  const result: Entries[] = [], hasBaseline = readBoolean(await requiredRow(tx, "select exists(select 1 from sqlite_master where name='hbs_note_baselines') as value", []), 'value');
  for (const [id, evidence] of await proofs(tx, targets)) {
    if (!readBoolean(await requiredRow(tx, 'select exists(select 1 from note_pages where id=?1) as value', [id]), 'value')) continue;
    const document = await loadDocumentValue(tx, id), saved: Removal[] = []; capture(document.blocks, null, targets, evidence, saved); if (saved.length === 0) continue;
    const raw = hasBaseline ? await tx.get('select baseline_json from hbs_note_baselines where page_id=?1', [id]) as SqlRow | undefined : undefined;
    const baseline = raw === undefined ? structuredClone(saved) : [];
    if (raw !== undefined) capture(decodeDocument(readText(raw, 'baseline_json')).blocks, null, targets, evidence, baseline);
    result.push({pageId: id, saved, baseline});
  }
  return result;
}
function promotedIds(blocks: readonly ChildIdentity[], removed: ReadonlySet<string>): Set<string> {
  const result = new Set<string>();
  for (const block of blocks) {if (removed.has(block.id)) for (const id of promotedIds(block.children, removed)) result.add(id); else result.add(block.id);}
  return result;
}
function insert(blocks: NoteDocumentBlock[], parent: string | null, removal: Removal, removed: ReadonlySet<string>): boolean {
  if (parent !== removal.parentId) {
    for (const block of blocks) {
      const children = [...block.children];
      if (insert(children, block.id, removal, removed)) {Object.assign(block, {children}); return true;}
    }
    return false;
  }
  if (blocks.some(block => block.id === removal.block.id)) throw new NotesError('InvalidInput', 'note_entry_history_changed: 页面入口已存在');
  const children = promotedIds(removal.children ?? childIdentities(removal.block.children), removed);
  const restored = {...structuredClone(removal.block), children: blocks.filter(block => children.has(block.id)).map(block => structuredClone(block))};
  for (let index = blocks.length - 1; index >= 0; index--) if (children.has(blocks[index]!.id)) blocks.splice(index, 1);
  const next = blocks.findIndex(block => block.id === removal.nextId), previous = blocks.findIndex(block => block.id === removal.previousId);
  const at = next >= 0 ? next : previous >= 0 ? previous + 1 : Number(removal.index < BigInt(blocks.length) ? removal.index : BigInt(blocks.length));
  blocks.splice(at, 0, restored); return true;
}
function restore(document: NoteDocument, entries: readonly Removal[]): NoteDocument {
  const blocks = structuredClone([...document.blocks]), removed = new Set(entries.map(entry => entry.block.id));
  for (const entry of entries) if (!insert(blocks, null, entry, removed)) throw new NotesError('InvalidInput', 'note_entry_history_changed: 页面入口原位置已不存在');
  return {...document, blocks};
}
export async function restoreSources(tx: Connection, entries: readonly Entries[]): Promise<string[]> {
  const result: string[] = [];
  for (const entry of entries) {
    const before = await loadDocumentFrom(tx, entry.pageId), document = restore(before.document, entry.saved);
    await savePreservingIn(tx, {document, expectedRevision: before.page.revision, saveReason: 'structure'}, before.document);
    const has = readBoolean(await requiredRow(tx, "select exists(select 1 from sqlite_master where name='hbs_note_baselines') as value", []), 'value');
    if (has) {
      const row = await tx.get('select baseline_json from hbs_note_baselines where page_id=?1', [entry.pageId]) as SqlRow | undefined;
      if (row !== undefined) {
        const document = decodeDocument(readText(row, 'baseline_json'));
        try {await storeBaseline(tx, entry.pageId, restore(document, entry.baseline));} catch (cause) {throw new NotesError('InvalidInput', `note_history_invalid: ${cause instanceof Error ? cause.message : String(cause)}`);}
      }
    }
    result.push(entry.pageId);
  }
  return result;
}
