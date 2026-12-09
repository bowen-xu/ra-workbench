import {openNoteProjectionRuntime} from '../../../../src/notes/catalog/node-runtime.mts';
import {sources} from '../../../../src/app/core-sources.mts';
import {text} from '../model-contracts-original/fixture.mts';
import {record} from '../model-contracts-original/fixture.mts';
import {borrowMutable} from '../model-contracts-original/fixture.mts';
/** Complete original qualification_fixture.rs, including no-domain-source assertions and saved note writer. */
import assert from 'node:assert/strict';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {encodeCanonicalJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {UserInput, TextElement} from '@research-assistant/agent-core/user-input';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AppStorePorts} from '../../../../src/storage/ports.mts';
import {appStoreSourcesDefault} from '../../../../src/storage/source-defaults.mts';
import {RuntimeEvents} from '../../../../src/runtime-events.mts';
import {createPageWithLinkIn, loadDocumentValue, saveDocumentIn} from '../../../../src/notes/index.mts';
import {ensurePaperResources} from '../../../../src/structured-resources.mts';
import type {PrepareRequest} from '../../../../src/agent/context-session/index.mts';
import {id, TempDir, withDb, ResourceSerde, type Connection, type Resource} from './fixture.mts';
import {SQL} from './references-original-resources.mts';
export const NOTE_BODY = 'Saved Core note 原文 Ω', PORTRAIT_BODY = 'Saved Core portrait body Ω';
type OwnedOpen={store:AppStore;runtime:Awaited<ReturnType<typeof openNoteProjectionRuntime>>};
const opened=new WeakMap<TestContext,OwnedOpen[]>();
function owners(t:TestContext):OwnedOpen[]{let entries=opened.get(t);if(entries!==undefined)return entries;entries=[];opened.set(t,entries);const retained=entries;t.after(async()=>{const errors:unknown[]=[];for(const entry of retained.reverse()){try{await entry.store.sharedAgentConnection().close();}catch(cause){errors.push(cause);}finally{entry.runtime.close();}}if(errors.length)throw new AggregateError(errors,'original qualification fixture close failed');});return entries;}
export async function open(root: string,t:TestContext): Promise<AppStore> {const runtime=await openNoteProjectionRuntime();let store:AppStore;try{store = await AppStore.openWithPaths({dataDirectory: path.join(root, 'store'), agentConfigurationDirectory: path.join(root, 'configuration')}, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...appStoreSourcesDefault(),...sources(),noteProjectionRuntime:runtime}));}catch(cause){runtime.close();throw cause;}owners(t).push({store,runtime});assert.equal(store.paperMetadataSource(), null); assert.equal(store.paperPortraitSource(), null); assert.equal(store.paperReadingSource(), null); assert.equal(store.retrievalTraceSource(), null); assert.equal(store.writingResourceSource(), null); assert.equal(store.nativeNoteTrace(), null); return store;}
export class Fixture {
  private constructor(readonly root: TempDir, readonly store: AppStore, readonly conversation: string, readonly note: string, readonly foreignNote: string, readonly portrait: string) {}
  static async create(t: TestContext): Promise<Fixture> {
    owners(t);const root = await TempDir.create(t), store = await open(root.path,t), conversation = id(), note = id(), foreignNote = id(), portrait = await withDb(store, async db => {
      await db.run(SQL['references/tests/qualification_fixture.rs'][0]!); await db.run(SQL['references/tests/qualification_fixture.rs'][1]!, [conversation]); await db.exec('BEGIN DEFERRED');
      for (const [current, paper] of [[note, 'paper'], [foreignNote, 'other']] as const) {await createPageWithLinkIn(db, {title: `Synthetic Note ${paper}`, parentPageId: null, parentBlockPosition: null}, {kind: 'paper', id: paper, labelSnapshot: paper}, current); await saveNote(db, current, 0n, NOTE_BODY);} await db.exec('COMMIT');
      const portrait = (await ensurePaperResources(db, 'paper')).find(resource => resource.kind === 'portrait'); assert.ok(portrait); await db.run(SQL['references/tests/qualification_fixture.rs'][2]!, [Buffer.from(encodeCanonicalJsonValue({description: PORTRAIT_BODY})).toString(), portrait.id]); return portrait.id;
    }); return new Fixture(root, store, conversation, note, foreignNote, portrait);
  }
  group(dynamic: boolean, excluded: boolean): Resource {return {kind: 'paperGroup', resourceId: 'paper', newMemberAccess: dynamic ? 'readWrite' : null, groupAccess: 'readOnly', parts: [{resource: {kind: 'paperNotes', resourceId: 'paper', excludedNoteIds: excluded ? [this.note] : []}, label: '阅读笔记', selected: true, access: 'readWrite'}, {resource: {kind: 'structuredObject', resourceId: this.portrait, access: null}, label: '画像', selected: !excluded, access: 'readWrite'}]};}
  request(resources: Resource[], userInput: UserInput[]): PrepareRequest {
    let text = 'Inspect the selected synthetic sources'; const textElements: TextElement[] = [];
    for (const [index, item] of userInput.entries()) {if (item.type !== 'mention') assert.fail('qualification fixture expects file mentions'); text += ' '; const startUtf16 = BigInt(text.length); text += '@' + item.name; textElements.push({startUtf16, endUtf16: BigInt(text.length), itemIndex: BigInt(index + 1)});}
    return {conversationId: this.conversation, requestId: id(), text, userInput: [{type: 'text', text, textElements}, ...userInput], resources, retrieval: null, model: null, queue: null};
  }
}
export async function saveNote(db: Connection, note: string, revision: bigint, text: string): Promise<void> {const document = await loadDocumentValue(db, note); borrowMutable(document.blocks[0]!).content = {kind: 'inline', items: [{type: 'text', text, styles: []}]}; await saveDocumentIn(db, {document, expectedRevision: revision, saveReason: 'manual'});}
export function mention(resource: Resource): UserInput {const encoded = decodeJsonValue(ResourceSerde.encode(resource)); assert.ok(encoded !== null && typeof encoded === 'object' && !Array.isArray(encoded)); assert.equal(typeof record(encoded).resourceId, 'string'); return {type: 'mention', name: 'Synthetic file mention Ω', target: {kind: 'file', sourceId: 'context:' + Buffer.from(encodeCanonicalJsonValue(encoded)).toString(), resourceId: text(record(encoded).resourceId), sourceUrl: null, revision: ''}};}
export function model() {return [{providerId: 'qualification-fixture', modelId: 'qualification-fixture', revision: null}, null, null] as const;}
