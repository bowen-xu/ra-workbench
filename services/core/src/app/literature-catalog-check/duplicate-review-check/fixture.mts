// Complete original duplicate_review_check/fixture.rs, c54f796.
import type {AppStore} from '../../../storage/index.mts';
import {createPageWithPaperIn, loadDocumentValue, saveDocumentIn} from '../../../notes/index.mts';
import {NoteDocumentSerde} from '../../../notes/model.mts';
import {F64BitsV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {field, wire} from '../duplicate-merge-check/values.mts';
import {reviewFixture as SQL, sql} from '../duplicate-merge-check/source-sql.mts';
export const NOTE = 'duplicate-review-core-note', BODY = 'Preserved synthetic Core-owned duplicate review body', ONE = 'candidate-one', NEAR = 'candidate-next-down', POINT = 'candidate-point72', IGNORE = 'candidate-ignore', FAIL = 'candidate-fail', PRIVATE_TRIGGER = 'private synthetic duplicate trigger text';
export async function seed(store: AppStore): Promise<JsonValue> {
  const guard = await store.connection(); try {await guard.raw.transaction(async tx => {
    await tx.exec(sql(SQL, 0)); await createPageWithPaperIn(tx, {title: 'Synthetic duplicate review Core note', parentPageId: null, parentBlockPosition: null}, null, NOTE);
    const document = await loadDocumentValue(tx, NOTE); if (document.blocks[0] === undefined) throw new Error('original first block missing');
    await saveDocumentIn(tx, {document: {...document, blocks: document.blocks.map((block, index) => index === 0 ? {...block, content: {kind: 'inline', items: [{type: 'text', text: BODY, styles: []}]}} : block)}, expectedRevision: 0n, saveReason: 'manual'});
    for (const [id, right, confidence, decision] of [[ONE, 'duplicate-right', 1, null], [NEAR, 'duplicate-right', F64BitsV1.parse('3fefffffffffffff').toF64(), null], [POINT, 'duplicate-right', 0.72, null], ['candidate-archived', 'duplicate-archived', 0.9, null], ['candidate-trashed', 'duplicate-trashed', 0.9, null], ['candidate-already-decided', 'duplicate-right', 1, 'keep_both']] as const) await tx.run(sql(SQL, 1), [id, right, confidence, decision]);
  });} finally {await guard.close();}
  const document = await note(store); if (field(document, 'blocks', 0, 'content', 'items', 0, 'text') !== BODY) throw new Error('original Core note writer did not retain the nonempty synthetic body'); return document;
}
export async function note(store: AppStore): Promise<JsonValue> {const guard = await store.connection(); try {return wire(NoteDocumentSerde, await loadDocumentValue(guard.raw, NOTE));} finally {await guard.close();}}
export async function addFaultCandidates(store: AppStore): Promise<void> {const guard = await store.connection(); try {for (const [id, confidence] of [[IGNORE, 1], [FAIL, 0.72]] as const) await guard.raw.run(sql(SQL, 2), [id, confidence]);} finally {await guard.close();}}
export async function setTrash(store: AppStore, value: string | null): Promise<void> {const guard = await store.connection(); try {if ((await guard.raw.run(sql(SQL, 3), [value])).changes !== 1) throw new Error('synthetic history endpoint state change did not affect one row');} finally {await guard.close();}}
