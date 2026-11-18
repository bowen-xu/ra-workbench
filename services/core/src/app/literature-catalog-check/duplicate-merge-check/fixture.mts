// Complete original duplicate_merge_check/fixture.rs, c54f796. Exact SQL in source-sql.mts.
import type {AppStore} from '../../../storage/index.mts';
import {createPageWithPaperIn, loadDocumentValue, saveDocumentIn} from '../../../notes/index.mts';
import {NoteDocumentSerde} from '../../../notes/model.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {field, wire, jsonText} from './values.mts';
import {mergeFixture as SQL, sql} from './source-sql.mts';
export const NOTE = 'duplicate-merge-core-note', BODY = 'Preserved synthetic Core-owned duplicate merge body';
const CONTENT = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
export class Case {readonly candidate = 'merge-main-candidate'; readonly survivor = 'merge-main-survivor'; readonly source = 'merge-main-source'; id(suffix: string): string {return `merge-main-${suffix}`;}}
export const makeCase = (): Case => new Case();
export async function note(store: AppStore): Promise<JsonValue> {const guard = await store.connection(); try {return wire(NoteDocumentSerde, await loadDocumentValue(guard.raw, NOTE));} finally {await guard.close();}}
export async function seed(store: AppStore): Promise<JsonValue> {
  const c = makeCase(), guard = await store.connection();
  try {await guard.raw.transaction(async tx => {
    await createPageWithPaperIn(tx, {title: 'Synthetic duplicate merge Core note', parentPageId: null, parentBlockPosition: null}, null, NOTE);
    const document = await loadDocumentValue(tx, NOTE); if (document.blocks[0] === undefined) throw new Error('original first block missing');
    await saveDocumentIn(tx, {document: {...document, blocks: document.blocks.map((block, index) => index === 0 ? {...block, content: {kind: 'inline', items: [{type: 'text', text: BODY, styles: []}]}} : block)}, expectedRevision: 0n, saveReason: 'manual'});
    await tx.run(sql(SQL, 0), [CONTENT]);
    for (const [id, title] of [[c.survivor, 'Synthetic merge survivor'], [c.source, 'Synthetic merge source']]) {await tx.run(sql(SQL, 1), [id, title]); await tx.run(sql(SQL, 2), [id, title]);}
    await tx.run(sql(SQL, 3), [c.id('attachment'), c.source, CONTENT]); await tx.run(sql(SQL, 4), [c.id('anchor'), c.source, c.id('attachment'), CONTENT]);
    await tx.run(sql(SQL, 5), [c.source, c.id('attachment')]); await tx.run(sql(SQL, 6), [c.id('identifier'), c.source, c.id('doi')]); await tx.run(sql(SQL, 7), [c.id('project')]);
    await tx.run(sql(SQL, 8), [c.id('project'), c.source]); await tx.run(sql(SQL, 9), [c.id('tag')]); await tx.run(sql(SQL, 10), [c.source, c.id('tag')]); await tx.run(sql(SQL, 11), [c.source]);
    await tx.run(sql(SQL, 12), [c.candidate, c.survivor, c.source]); const paper = jsonText({kind: 'paper', id: c.source});
    await tx.run(sql(SQL, 13), [c.id('statement'), paper]); await tx.run(sql(SQL, 14), [c.id('annotation'), c.id('statement'), NOTE]);
    await tx.run(sql(SQL, 15), [NOTE, c.id('anchor'), c.source, c.id('attachment'), CONTENT]); const configured = await tx.run(sql(SQL, 16));
    if (configured.changes !== 1) throw new Error('synthetic embedding configuration row missing');
  }); await guard.raw.exec(sql(SQL, 17));} finally {await guard.close();}
  const value = await note(store); if (field(value, 'blocks', 0, 'content', 'items', 0, 'text') !== BODY) throw new Error('Core writer did not preserve the synthetic merge note body'); return value;
}
