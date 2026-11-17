// Original page_entries.rs, c54f796. Explicit entry edits change S and scoped B in one transaction.
import {readShape, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import type {NoteDocument, NoteDocumentBlock} from './model.mts';
import {NoteDocumentSerde} from './model.mts';
import {loadDocumentFrom, loadDocumentValue, savePreservingIn} from './document-repository.mts';
import {storeBaseline} from './hbs.mts';
import {NotesError} from './error.mts';
import {readText, readBoolean, requiredRow, jsonField, jsonText, jsonParse, jsonValueEqual, type SqlRow} from './sql-values.mts';
type Proofs = Map<string, Map<string, string>>;
function target(block: NoteDocumentBlock): string | null {
  return jsonText(block.content, 'kind') === 'reference' && jsonText(block.content, 'targetKind') === 'note_page' ? jsonText(block.content, 'targetId') ?? null : null;
}
function collect(blocks: readonly NoteDocumentBlock[], id: string, entries: Map<string, string>): void {
  for (const block of blocks) {if (target(block) === id) entries.set(block.id, id); collect(block.children, id, entries);}
}
export async function proofs(tx: Connection, targets: ReadonlySet<string>): Promise<Proofs> {
  const result: Proofs = new Map();
  const entries = (page: string): Map<string, string> => {let value = result.get(page); if (value === undefined) {value = new Map(); result.set(page, value);} return value;};
  for (const id of targets) {
    const rows = await tx.all("select b.page_id,b.id from note_links l join note_blocks b on b.id=l.source_block_id where l.target_kind='note_page' and l.target_id=?1 and b.status='active' and json_extract(b.props_json,'$.pageEntry')=1", [id]) as SqlRow[];
    for (const row of rows) entries(readText(row, 'page_id')).set(readText(row, 'id'), id);
    if (!readBoolean(await requiredRow(tx, "select exists(select 1 from sqlite_master where type='table' and name='hbs_commit_receipts') as value", []), 'value')) continue;
    const receipts = await tx.all("select result_json from hbs_commit_receipts where kind='note' and resource_id=?1 and json_extract(result_json,'$.creationFingerprint') is not null", [id]) as SqlRow[];
    for (const row of receipts) {
      try {
        const receipt = jsonParse(readText(row, 'result_json')), source = jsonField(receipt, 'source'); if (source == null) continue;
        const document = readShape(NoteDocumentSerde.shape, jsonField(source, 'document') ?? null) as NoteDocument;
        collect(document.blocks, id, entries(document.pageId));
      } catch (cause) {throw new NotesError('InvalidInput', `note_entry_receipt_invalid: ${cause instanceof Error ? cause.message : String(cause)}`);}
    }
  }
  return new Map([...result].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
}
function remove(blocks: readonly NoteDocumentBlock[], targets: ReadonlySet<string>, proofs: ReadonlyMap<string, string>): NoteDocumentBlock[] {
  return blocks.flatMap(block => {
    const id = target(block), owned = id !== null && targets.has(id) && (block.type === 'childPage' || jsonField(block.props, 'pageEntry') === true || proofs.get(block.id) === id);
    const children = remove(block.children, targets, proofs); return owned ? children : [{...block, children}];
  });
}
export async function detach(tx: Connection, trashed: ReadonlySet<string>): Promise<Set<string>> {
  const changed = new Set<string>();
  for (const [id, proof] of await proofs(tx, trashed)) {
    if (!readBoolean(await requiredRow(tx, 'select exists(select 1 from note_pages where id=?1) as value', [id]), 'value')) continue;
    const before = await loadDocumentFrom(tx, id), after = {...before.document, blocks: remove(before.document.blocks, trashed, proof)};
    if (jsonValueEqual(writeShape(NoteDocumentSerde.shape, after), writeShape(NoteDocumentSerde.shape, before.document))) continue;
    await savePreservingIn(tx, {document: after, expectedRevision: before.page.revision, saveReason: 'structure'}, before.document); changed.add(id);
  }
  return changed;
}
export async function synchronizeBaselines(tx: Connection, changed: ReadonlySet<string>, targets: ReadonlySet<string>, trashed: ReadonlySet<string>): Promise<void> {
  if (!readBoolean(await requiredRow(tx, "select exists(select 1 from sqlite_master where type='table' and name='hbs_note_baselines') as value", []), 'value')) return;
  const sourceProofs = await proofs(tx, trashed);
  for (const id of changed) {
    const row = await tx.get('select baseline_json from hbs_note_baselines where page_id=?1', [id]) as SqlRow | undefined; if (row === undefined) continue;
    let baseline: NoteDocument;
    try {baseline = NoteDocumentSerde.decode(new TextEncoder().encode(readText(row, 'baseline_json')));} catch (cause) {throw new NotesError('InvalidInput', `note_entry_baseline_invalid: ${cause instanceof Error ? cause.message : String(cause)}`);}
    const current = await loadDocumentValue(tx, id), owned = (block: NoteDocumentBlock): boolean => {const id = target(block); return block.type === 'childPage' && id !== null && targets.has(id);};
    const blocks = baseline.blocks.filter(block => !owned(block));
    for (const [index, block] of current.blocks.entries()) {
      if (!owned(block)) continue;
      const next = current.blocks.slice(index + 1).map(block => blocks.findIndex(candidate => candidate.id === block.id)).find(index => index >= 0);
      let previous: number | undefined;
      for (const prior of current.blocks.slice(0, index).reverse()) {const found = blocks.findIndex(candidate => candidate.id === prior.id); if (found >= 0) {previous = found + 1; break;}}
      blocks.splice(next ?? previous ?? Math.min(index, blocks.length), 0, structuredClone(block));
    }
    baseline = {...baseline, blocks: remove(blocks, trashed, sourceProofs.get(id) ?? new Map())};
    try {await storeBaseline(tx, id, baseline);} catch (cause) {throw new NotesError('InvalidInput', `note_entry_baseline_failed: ${cause instanceof Error ? cause.message : String(cause)}`);}
  }
}
