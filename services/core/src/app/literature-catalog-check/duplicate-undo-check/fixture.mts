// Complete original duplicate_undo_check/fixture.rs; original noncanonical NAL term field order retained.
import type {AppStore} from '../../../storage/index.mts';
import {createPageWithPaperIn, loadDocumentValue, saveDocumentIn} from '../../../notes/index.mts';
import {NoteDocumentSerde} from '../../../notes/model.mts';
import {MergeSnapshotSerde, type MergeSnapshot} from '@research-assistant/workbench-backend-sdk/duplicate-merge';
import type {NalTerm, NalStatement} from '@research-assistant/workbench-backend-sdk/nal-state';
import type {NalAnnotation} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {field, wire, jsonText} from '../duplicate-merge-check/values.mts';
import {undoFixture as SQL, sql} from '../duplicate-merge-check/source-sql.mts';
export const NOTE = 'duplicate-undo-core-note', BODY = 'Preserved synthetic Core-owned duplicate undo body';
const CONTENT = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
export type Mode = 'Full' | 'NoClassification' | 'NoNal';
export class Case {constructor(readonly id: string, readonly survivor: string, readonly source: string, public snapshot: MergeSnapshot, readonly mode: Mode) {} identity(suffix: string): string {return `${this.id}-${suffix}`;}}
function storedTerm(term: NalTerm): string {switch (term.kind) {case 'concept': return `{"id":${jsonText(term.id)},"kind":"concept"}`; case 'paper': return `{"id":${jsonText(term.id)},"kind":"paper"}`; case 'product': return `{"terms":[${term.terms.map(storedTerm).join(',')}],"kind":"product"}`;}}
export async function note(store: AppStore): Promise<JsonValue> {const guard = await store.connection(); try {return wire(NoteDocumentSerde, await loadDocumentValue(guard.raw, NOTE));} finally {await guard.close();}}
export async function seedNote(store: AppStore): Promise<JsonValue> {
  const guard = await store.connection(); try {await guard.raw.transaction(async tx => {
    await createPageWithPaperIn(tx, {title: 'Synthetic duplicate undo Core note', parentPageId: null, parentBlockPosition: null}, null, NOTE);
    const document = await loadDocumentValue(tx, NOTE); if (document.blocks[0] === undefined) throw new Error('original first block missing');
    await saveDocumentIn(tx, {document: {...document, blocks: document.blocks.map((block, index) => index === 0 ? {...block, content: {kind: 'inline', items: [{type: 'text', text: BODY, styles: []}]}} : block)}, expectedRevision: 0n, saveReason: 'manual'});
    await tx.run(sql(SQL, 0), [CONTENT]);
  });} finally {await guard.close();}
  const document = await note(store); if (field(document, 'blocks', 0, 'content', 'items', 0, 'text') !== BODY) throw new Error('Core writer did not preserve the synthetic undo body'); return document;
}
export async function seed(store: AppStore, label: string, mode: Mode): Promise<Case> {
  const id = `undo-${label}`, survivor = `${id}-survivor`, source = `${id}-source`, identity = (suffix: string) => `${id}-${suffix}`;
  const keep = {itemId: survivor, collectionId: identity('collection-a-keep')}, added = {itemId: survivor, collectionId: identity('collection-b-added')}, assignment = {itemId: survivor, relationId: identity('relation')};
  const first: NalStatement = {id: identity('statement-keep'), subject: {kind: 'paper', id: survivor}, predicate: {kind: 'product', terms: [{kind: 'paper', id: source}, {kind: 'concept', id: 'shape-valid-missing-concept'}]}, origin: 'human'};
  const second: NalStatement = {id: identity('statement-added'), subject: {kind: 'product', terms: [{kind: 'paper', id: survivor}, {kind: 'product', terms: [{kind: 'paper', id: source}]}]}, predicate: {kind: 'concept', id: 'shape-valid-missing-concept'}, origin: 'legacy'};
  const annotation: NalAnnotation = {id: identity('annotation'), targetKind: 'statement', targetId: second.id, notePageId: NOTE};
  const snapshot: MergeSnapshot = {classification: mode === 'NoClassification' ? null : {nal: mode === 'NoNal' ? null : {before: [first], after: [first, second], before_annotations: [], after_annotations: [annotation]}, beforeMemberships: [keep], beforeAssignments: [], afterMemberships: [keep, added], afterAssignments: [assignment]}, candidateId: identity('candidate'), attachmentIds: [identity('attachment')], identifierIds: [identity('identifier')], anchorIds: [identity('anchor')], addedProjectIds: [identity('project')], addedTagIds: [identity('tag')], addedProvenanceFields: ['url'], createdReadingState: false, mergedArchivedAt: null};
  const guard = await store.connection(); try {await guard.raw.transaction(async tx => {
    for (const [paper, title, archived] of [[survivor, `Survivor ${label}`, null], [source, `Source ${label}`, 'merged-archive']] as const) {await tx.run(sql(SQL, 1), [paper, title, archived]); await tx.run(sql(SQL, 2), [paper, title]);}
    for (const member of [keep, added]) {await tx.run(sql(SQL, 3), [member.collectionId, member.collectionId]); await tx.run(sql(SQL, 4), [survivor, member.collectionId]);}
    await tx.run(sql(SQL, 5), [assignment.relationId, keep.collectionId, added.collectionId]); await tx.run(sql(SQL, 6), [survivor, assignment.relationId]);
    for (const statement of [first, second]) await tx.run(sql(SQL, 7), [statement.id, storedTerm(statement.subject), storedTerm(statement.predicate), statement.origin]);
    await tx.run(sql(SQL, 8), [annotation.id, annotation.targetId, NOTE]); await tx.run(sql(SQL, 9), [identity('attachment'), survivor, CONTENT]); await tx.run(sql(SQL, 10), [identity('anchor'), survivor, identity('attachment'), CONTENT]); await tx.run(sql(SQL, 11), [survivor, identity('attachment')]);
    await tx.run(sql(SQL, 12), [identity('identifier'), survivor, identity('doi')]); await tx.run(sql(SQL, 13), [identity('project'), identity('project')]); await tx.run(sql(SQL, 14), [identity('project'), survivor]);
    await tx.run(sql(SQL, 15), [identity('tag')]); await tx.run(sql(SQL, 16), [survivor, identity('tag')]); await tx.run(sql(SQL, 17), [survivor]); await tx.run(sql(SQL, 18), [snapshot.candidateId, survivor, source]); await tx.run(sql(SQL, 19), [id, survivor, source, Buffer.from(MergeSnapshotSerde.encode(snapshot)).toString('utf8')]);
    await tx.run(sql(SQL, 20), [NOTE, identity('anchor'), survivor, `Survivor ${label}`, identity('attachment'), CONTENT]);
  });} finally {await guard.close();}
  return new Case(id, survivor, source, snapshot, mode);
}
export async function changeSnapshot(store: AppStore, c: Case, raw: string): Promise<void> {const guard = await store.connection(); try {await guard.raw.run(sql(SQL, 21), [c.id, raw]);} finally {await guard.close();}}
