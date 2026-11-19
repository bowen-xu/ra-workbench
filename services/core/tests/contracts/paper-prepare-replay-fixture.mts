import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {TestContext} from 'node:test';
import type {PaperContextPreview, PaperContextError} from '../../src/ai/paper-reading-contracts.mts';
import type {PaperReadingSource} from '../../src/ai/paper-reading-source.mts';
import {PaperReadingImages} from '../../src/ai/reading-support.mts';
import {StaticPaperContextReader, type ReplayObservation} from '../../src/agent/reading-context.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {PaperPrepareIntent} from '../../src/data-interface/sql-immediate/paper-prepare.mts';
import {fixture as base, conversation, model} from './context-prepare-replay-fixture.mts';
export {conversation};
export const paper = 'synthetic-paper', snapshot = 'synthetic-snapshot', contextHash = 'a'.repeat(64);
export const fence = {epoch: '10000000-0000-4000-8000-000000000010', position: 9007199254740993n};
const item = {id: 'item-1', attachmentId: 'attachment', contentSha256: 'b'.repeat(64), parseRunId: 'parse', rawRef: '#/texts/0', kind: 'text', label: null,
  pageIndex: 0, regions: [], charspan: null, sourceTextHash: null, text: '原证据 Ω 🧪', tableJson: null, imageContentSha256: null};
export function intent() {return new PaperPrepareIntent({conversationId: conversation, requestId: randomUUID(), paperId: paper, paperContextSnapshotId: snapshot, expectedContextHash: contextHash,
  retrieval: null, text: 'Explain 🙂', userInput: [{type: 'text', text: 'Explain 🙂', textElements: []}], model: null, sessionConfig: null, turnConfig: null}, null);}
export async function fixture(t: TestContext, bigint = false) {
  const f = await base(t); if (bigint) f.sql.configure('integerMode', 'bigint');
  await f.sql.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Synthetic','original','original')", paper);
  await f.sql.run("insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at) values(?1,?2,?3,1,'original')", snapshot, paper, contextHash);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper',?2)", conversation, paper);
  const state: {preview: PaperContextPreview; error: PaperContextError | Error | null; reads: number; pause: boolean} = {
    preview: {schemaVersion: 1, paperId: paper, snapshotId: snapshot, contextHash, attachments: [{attachmentId: 'attachment', contentSha256: 'b'.repeat(64), parseRunId: 'parse', ordinal: 0n}], items: [{sourceId: 'paper-source-1', item}]},
    error: null, reads: 0, pause: false,
  };
  function unused(): never {throw new Error('unexpected synthetic source callback');}
  const selected: PaperReadingSource = {attachmentPath: unused, prepare: unused, snapshotReady: unused, build: unused, persist: unused, load: unused, recanonicalize: unused,
    async preview(_db, request) {assert.deepEqual(request, {paperId: paper, snapshotId: snapshot, expectedContextHash: contextHash}); state.reads++; if (state.error !== null) throw state.error; return structuredClone(state.preview);},
    latest: unused, snapshotHash: unused, validationLatestSnapshot: unused, snapshotEvidenceRows: unused, itemGeometry: unused, frozenEvidenceBelongs: unused, saveImages: unused, validateImages: unused};
  const observations: ReplayObservation[] = [];
  class Reader extends StaticPaperContextReader {
    override async observeReplay(value: ReplayObservation) {observations.push(value); if (state.pause) {state.pause = false; throw Flow.need({kind: 'resources'} as const);}}
  }
  const reader = new Reader(selected), store = f.store.withTestPaperReadingSource(selected);
  async function image() {
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBmkAAAAASUVORK5CYII=', 'base64');
    const hash = await new PaperReadingImages(f.sql, store).save('data:image/png;base64,' + bytes.toString('base64'));
    state.preview = {...state.preview, items: [...state.preview.items, {sourceId: 'picture-source', item: {...item, id: 'picture', rawRef: '#/pictures/0', kind: 'picture', text: null, imageContentSha256: hash}}]};
    return {bytes, hash};
  }
  return Object.assign(f, {reader, selected, state, observations, paperSource: {store, model}, image});
}
