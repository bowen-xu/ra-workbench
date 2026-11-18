/** Entire original rich_review.rs block, fixture, request, body and resolve helpers. */
import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import type {NoteDocument,NoteDocumentBlock} from '../../../../src/notes/model.mts';
import * as note from '../../../../src/agent/text-tools/note.mts';
import * as noteReview from '../../../../src/agent/text-tools/note-review/index.mts';
import {fixture,read,path,review,withDb,notes,object,array,string,type Fixture} from './fixture.mts';
export {note,noteReview};export type {Fixture,NoteDocument,NoteDocumentBlock};
export function must<T>(value:T|null|undefined):T{assert.ok(value!==null&&value!==undefined);return value;}
export function request(f:Fixture,review:import('../../../../src/agent/text-tools/decisions.mts').Review,action:string,chunk:number|null):noteReview.Request{return{conversationId:f.tools.record.conversation_id,proposalId:review.proposalId,generation:review.generation,requestId:randomUUID(),pageId:f.page,action,chunkId:chunk===null?null:must(review.pages.find(page=>page.pageId===f.page)).chunks[chunk].id,document:null,historyRequestId:null,direction:null,expectedRevision:null};}
export function body(document:NoteDocument,index:number):string{return string(object(array(object(document.blocks[index].content).items)[0]).text);}
export function resolve(f:Fixture,input:noteReview.Request):Promise<noteReview.Receipt>{return noteReview.resolveIn(f.tools.store,input);}
export function block(id:string,text:string):NoteDocumentBlock{return{id,type:'paragraph',props:{privateSidecar:'kept'},content:{kind:'inline',items:[{type:'text',text,styles:[]}]},children:[]};}
export async function richFixture(t:Parameters<typeof fixture>[0]):Promise<Fixture>{const f=await fixture(t,true);await withDb(f,async db=>{const current=await note.load(db,f.page),document:NoteDocument={title:null,schemaVersion:1,pageId:current.pageId,blocks:[block('first','first old'),block('middle','middle unchanged'),block('third','third old')]};await db.exec('BEGIN');await notes.saveDocumentIn(db,{document,expectedRevision:current.revision,saveReason:'manual'});await db.exec('COMMIT');});return f;}
export async function twoChanges(f:Fixture){await read(f,path(f.page));const result=object(await f.tools.apply('two-changes',`*** Begin Patch\n*** Update File: ${path(f.page)}\n@@\n-first old\n+first new\n@@\n-third old\n+third new\n*** End Patch`));assert.equal(object(array(result.targets)[0]).status,'applied');return review(f);}
export function request(f:Fixture,review:Awaited<ReturnType<typeof twoChanges>>,action:string,chunk:number|null):noteReview.Request{return{conversationId:f.tools.record.conversation_id,proposalId:review.proposalId,generation:review.generation,requestId:randomUUID(),pageId:f.page,action,chunkId:chunk===null?null:must(review.pages.find(p=>p.pageId===f.page)).chunks[chunk].id,document:null,historyRequestId:null,direction:null,expectedRevision:null};}
export function body(document:NoteDocument,index:number):string{return string(object(array(object(document.blocks[index].content).items)[0]).text);}
export function resolve(f:Fixture,request:noteReview.Request){return noteReview.resolveIn(f.tools.store,request);}
