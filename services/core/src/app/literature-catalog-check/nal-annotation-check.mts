import {integer as sqlInteger} from '../../storage/sql-values.mts';
import {withFirstBlockContent} from './note-fixture.mts';
import type {BindValue} from '@appthreat/sqlite3';
// Original nal_annotation_check.rs: real startup, Core Note, rollback and cold reopen.
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {NalAnnotationSerde,type NalAnnotation,type NalAnnotationRequest} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {deferredTransaction} from '../../notes/transaction.mts';
import * as notes from '../../notes/index.mts';
import * as fixture from './nal-bootstrap-check/fixture.mts';
import * as readback from './nal-bootstrap-check/readback.mts';
import * as failures from './nal-annotation-check/failures.mts';
import * as cold from './nal-annotation-check/reopen.mts';

export const TARGET='bootstrap-endpoint';
export const CREATED_BODY='Synthetic Core-owned annotation note body';
export function request(target:string,title:string):NalAnnotationRequest{return{targetKind:'concept',targetId:target,title};}
export async function ensure(store:AppStore,service:LiteratureTraceService,key:string,input:NalAnnotationRequest):Promise<NalAnnotation>{return service.ensureNalAnnotation(store.sharedAgentConnection(),key,input);}
async function saveCoreBody(store:AppStore,page:string):Promise<JsonValue>{
  const db=await store.connection();
  try{await deferredTransaction(db.raw,async tx=>{
    const original=await notes.loadDocumentValue(tx,page),first=original.blocks[0];
    if(!first)throw new Error('Core-created annotation note has no initial block');
    const document=withFirstBlockContent(original,{kind:'inline',items:[{type:'text',text:CREATED_BODY,styles:[]}]});
    const row=await tx.get('select revision from note_pages where id=?1',[page]);
    if(!row)throw new Error('Query returned no rows');
    await notes.saveDocumentIn(tx,{document,expectedRevision:sqlInteger(row.revision),saveReason:'manual'});
  });}finally{await db.close();}
  return fixture.note(store,page);
}
export async function storedAnnotation(store:AppStore,annotation:NalAnnotation):Promise<boolean>{
  const db=await store.connection();try{
    const row=await db.raw.get('select exists(select 1 from nal_annotations where id=?1 and concept_id=?2 and statement_id is null and note_page_id=?3) as present',[annotation.id,annotation.targetId,annotation.notePageId]);
    return annotation.targetKind==='concept'&&(row?.present===1||row?.present===1n);
  }finally{await db.close();}
}
async function execute(store:AppStore,sql:string,values:readonly BindValue[]):Promise<bigint|number>{const db=await store.connection();try{return(await db.raw.run(sql,[...values])).changes;}finally{await db.close();}}
const object=(value:JsonValue)=>value as Record<string,JsonValue>;
export async function run(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
  const invalid=await failures.invalidBeforeSql(store,service,key),[oldNote,queueAttempts]=await fixture.seed(store),oldDocument=await fixture.note(store,oldNote),noteAttempts=await failures.observeNotes(store),malformedBefore=await readback.snapshot(store);
  const malformed=await failures.call(store,service,key,request(TARGET,'Synthetic malformed-startup annotation'),'invalid_input','关系数据结构无效','rolledBack'),malformedQueueAttempts=Atomics.load(queueAttempts,0);
  if(malformedQueueAttempts===0n||Atomics.load(noteAttempts,0)!==0n||!rustEqual(await readback.snapshot(store),malformedBefore)||!rustEqual(await fixture.note(store,oldNote),oldDocument))throw new Error('malformed startup did not roll back full startup/queue before creating a Core note');
  // Repair only the synthetic malformed row. Its Core page/document/history remain.
  const repaired=await execute(store,'delete from nal_statements where id=?1',[fixture.BAD]);
  if(repaired!==1&&repaired!==1n)throw new Error('synthetic malformed Fact repair did not affect one row');
  const linkFailure=await failures.writeFailure(store,service,key,true,queueAttempts,noteAttempts),revisionFailure=await failures.writeFailure(store,service,key,false,queueAttempts,noteAttempts);
  if(!rustEqual(await fixture.note(store,oldNote),oldDocument))throw new Error('failed ensures altered the preexisting Core document');
  const displayTitle='界'.repeat(240),notesBeforeCreate=Atomics.load(noteAttempts,0),annotation=await ensure(store,service,key,request(TARGET,` \t${displayTitle}\n `)),created=await fixture.note(store,annotation.notePageId);
  if(annotation.targetKind!=='concept'||annotation.targetId!==TARGET||annotation.id.length===0||!await storedAnnotation(store,annotation)||annotation.notePageId===oldNote||object(created).title!==displayTitle||Atomics.load(noteAttempts,0)!==notesBeforeCreate+1n||await readback.scalar(store,'select count(*) from note_pages')!==2n||await readback.scalar(store,'select legacy_imported=1 and relation_semantics_version=1 from nal_state where id=1')!==1n)throw new Error('successful ensure did not return its original annotation and one Core-created trimmed-title note');
  const newDocument=await saveCoreBody(store,annotation.notePageId),blocks=object(newDocument).blocks as JsonValue[];
  if(object((object(object(blocks[0]!).content!).items as JsonValue[])[0]!).text!==CREATED_BODY)throw new Error('original Core note writer did not preserve the synthetic body');
  const metadata=await readback.metadata(store),changed=await execute(store,"update note_pages set status='trashed' where id=?1",[annotation.notePageId]);
  if(changed!==1&&changed!==1n)throw new Error('synthetic annotation page status update failed');
  const stable=await readback.snapshot(store),existingNoteAttempts=Atomics.load(noteAttempts,0),longTitleFailures:JsonValue[]=[];
  for(const length of [241,300]){
    const title='界'.repeat(length);
    if(!rustEqual(await ensure(store,service,key,request(TARGET,title)),annotation)||!rustEqual(await readback.snapshot(store),stable))throw new Error('Existing trashed annotation was recreated or changed by a legal NAL long title');
    // Only Create reaches the Core trimmed 240-character title limit.
    longTitleFailures.push(await failures.call(store,service,key,request(fixture.PLACEHOLDER,title),'invalid_input','笔记创建失败，请重试','rolledBack'));
    if(!rustEqual(await readback.snapshot(store),stable)||Atomics.load(noteAttempts,0)!==existingNoteAttempts)throw new Error('long-title Create failure changed the committed annotation/startup/Core note');
  }
  if(!rustEqual(await fixture.note(store,oldNote),oldDocument)||!rustEqual(await fixture.note(store,annotation.notePageId),newDocument)||!rustEqual(await readback.metadata(store),metadata))throw new Error('annotation calls changed retained documents or bootstrap metadata/queue');
  return{annotation:decodeJsonValue(NalAnnotationSerde.encode(annotation)),oldNoteId:oldNote,oldNoteDocument:oldDocument,newNoteDocument:newDocument,sqlSnapshot:stable,metadata,invalidRequestFailure:invalid,malformedStartupFailure:malformed,linkRollbackFailure:linkFailure,finalRevisionRollbackFailure:revisionFailure,createLongTitleFailures:longTitleFailures,malformedStartupQueueAttempts:malformedQueueAttempts,wholeStartupAndCoreNoteRolledBack:true,createdNoteSavedByCore:true,existingTrashedLongTitlePreserved:true,existingDidNotCreatePage:true,coreOnly:true};
}
export async function reopen(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{return cold.run(store,service,key,directory);}
