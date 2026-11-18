// Complete original nal_bootstrap_check.rs real bootstrap and cold-open checks.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {NalStateSerde,type NalState,type NalTerm} from '@research-assistant/workbench-backend-sdk/nal-state';
import {decodeJsonValue,encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {NativeHostErrorSerde,type NativeHostError} from '../../runtime-plugins/native/diagnostics.mts';
import * as fixture from './nal-bootstrap-check/fixture.mts';
import * as readback from './nal-bootstrap-check/readback.mts';
const wire=(state:NalState):JsonValue=>decodeJsonValue(NalStateSerde.encode(state));
async function read(store:AppStore,service:LiteratureTraceService,key:string):Promise<NalState>{return service.readNalBootstrap(store.sharedAgentConnection(),key);}
async function remove(store:AppStore,id:string):Promise<number|bigint>{const db=await store.connection();try{return(await db.raw.run('delete from nal_statements where id=?1',[id])).changes;}finally{await db.close();}}
export async function run(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
  const[note,queueAttempts]=await fixture.seed(store),noteBefore=await fixture.note(store,note),before=await readback.snapshot(store);
  let failed:NativeHostError|null=null;try{await service.readNalBootstrap(store.sharedAgentConnection(),key);}catch(error){failed=error as NativeHostError;}if(!failed)throw new Error('malformed final fact unexpectedly committed bootstrap');
  const failure=failed,failureJson=decodeJsonValue(NativeHostErrorSerde.encode(failure)) as Record<string,JsonValue>,attempted=Atomics.load(queueAttempts,0),outcome=failureJson.bootstrapOutcome as Record<string,JsonValue>;
  if(failure.code!=='invalid_input'||failure.message!=='关系数据结构无效'||outcome?.status!=='rolledBack'||failure.packageKey!==key||failure.instanceId===null||failure.requestId===null||attempted===0n||!rustEqual(await readback.snapshot(store),before)||!rustEqual(await fixture.note(store,note),noteBefore))throw new Error(`native bootstrap did not roll back all original writes/queue after final fact decode: ${String(failure)}; queue attempts=${attempted}`);
  const repairedRows=await remove(store,fixture.BAD);if(repairedRows!==1&&repairedRows!==1n)throw new Error('synthetic malformed row repair did not affect exactly one row');
  const imported=await read(store,service,key);assertImport(imported,note);
  if(!rustEqual(await fixture.note(store,note),noteBefore)||imported.statements.length!==8||await readback.scalar(store,'select legacy_imported=1 and relation_semantics_version=1 from nal_state where id=1')!==1n)throw new Error('complete original import/repair state, flags or Core note differs');
  const metadata=await readback.metadata(store),stable=await readback.snapshot(store);if(!rustEqual(await read(store,service,key),imported)||!rustEqual(await readback.snapshot(store),stable))throw new Error('completed bootstrap repeated import/repair or rewrote persistent metadata');
  const linked=imported.statements.find(statement=>statement.subject.kind==='product'&&statement.subject.terms.some(term=>term.kind==='concept'&&term.id===fixture.PLACEHOLDER));if(!linked)throw new Error('new imported placeholder reference missing');
  const linkedRows=await remove(store,linked.id);if(linkedRows!==1&&linkedRows!==1n)throw new Error('synthetic linked statement removal failed');
  const finalState=await read(store,service,key);
  if(finalState.concepts.some(concept=>concept.id===fixture.PLACEHOLDER)||finalState.statements.length!==7||finalState.revision!==imported.revision+1n||await readback.scalar(store,"select deleted_at is not null from concepts where id='bootstrap-obsolete'")!==1n||await readback.scalar(store,"select count(*) from concept_search where concept_id='bootstrap-obsolete'")!==0n||!rustEqual(await fixture.note(store,note),noteBefore))throw new Error('unused placeholder cleanup did not preserve original lifecycle and Core note');
  const finalSnapshot=await readback.snapshot(store);if(!rustEqual(await read(store,service,key),finalState)||!rustEqual(await readback.snapshot(store),finalSnapshot))throw new Error('final bootstrap read did not remain persistent and idempotent');
  return{state:wire(finalState),initialImportedState:wire(imported),sqlSnapshot:finalSnapshot,noteId:note,noteDocument:noteBefore,metadata,finalDecodeFailure:failureJson,wholeBootstrapRolledBack:true,failedQueueInsertAttempts:attempted,sameTransactionNewReferenceProtectedPlaceholder:true,unusedPlaceholderCleaned:true,repairStatementIdPreserved:true,completeImportBranches:true,completedReadsDidNotWrite:true,coreOnly:true};
}
function assertImport(state:NalState,note:string):void{
  const concept=(label:string):string=>{const found=state.concepts.find(concept=>concept.label===label);if(!found)throw new Error('expected imported concept missing');return found.id;};
  const a=concept('Synthetic collection A'),b=concept('Synthetic collection B'),symmetric=concept('Synthetic symmetric relation'),membership=concept('原归类'),tagged=concept('旧关系标注');
  const has=(subject:NalTerm,predicate:string):boolean=>state.statements.some(statement=>rustEqual(statement.subject,subject)&&rustEqual(statement.predicate,term(predicate)));
  if(!has(product([term(a),term(b)]),symmetric)||!has(product([term(b),term(a)]),symmetric)||!has(product([{kind:'paper',id:'bootstrap-paper'},term(a)]),membership)||!has(product([{kind:'paper',id:'bootstrap-paper'},term(b)]),membership)||!has(product([{kind:'paper',id:'bootstrap-paper'},product([term(a),term(b)]),term(symmetric)]),tagged)||!state.concepts.some(concept=>concept.id===fixture.PLACEHOLDER))throw new Error('import omitted direction, membership, assignment or linked placeholder');
  const subfield=concept('旧上下位关系');if(!has(product([term(b),term(a)]),subfield))throw new Error('sub-field import changed its original non-inheritance product');
  const repaired=state.statements.find(statement=>statement.id===fixture.REPAIR);if(!repaired)throw new Error('original repair statement id was replaced');const repairPredicate=concept('旧上下位关系`旧归类-2');
  if(!rustEqual(repaired.subject,product([term('bootstrap-endpoint'),term('bootstrap-endpoint')]))||!rustEqual(repaired.predicate,term(repairPredicate))||repaired.origin!=='legacy'||!state.annotations.some(annotation=>annotation.id==='bootstrap-repair-note'&&annotation.targetId===fixture.REPAIR&&annotation.notePageId===note)||state.annotations.some(annotation=>annotation.id==='bootstrap-bad-note'))throw new Error('repair lost original statement/annotation or ordered name collision semantics');
}
function term(id:string):NalTerm{return{kind:'concept',id};}
function product(terms:NalTerm[]):NalTerm{return{kind:'product',terms};}
export async function reopen(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{
  const original=decodeJsonValue(await readFile(join(directory,'receipt.json'))) as Record<string,JsonValue>;
  if(original.status!=='passed-nal-bootstrap-native-core-only'||original.packageKey!==key)throw new Error('cold bootstrap reopen requires this exact successful package receipt');
  const expected=NalStateSerde.decode(encodeJsonValue(original.state!)),before=await readback.snapshot(store);if(!rustEqual(before,original.sqlSnapshot))throw new Error('cold SQL/log reopen changed committed bootstrap metadata before native read');
  const actual=await read(store,service,key),after=await readback.snapshot(store),note=original.noteId;if(typeof note!=='string')throw new Error('original Core note id missing');
  if(!rustEqual(actual,expected)||!rustEqual(before,after)||!rustEqual(await fixture.note(store,note),original.noteDocument)||!rustEqual(await readback.metadata(store),original.metadata))throw new Error('cold reopened bootstrap changed complete State, metadata, queue or Core note');
  return{state:wire(actual),sqlSnapshot:after,noteId:note,noteDocument:original.noteDocument!,metadata:original.metadata!,sameCompleteState:true,sameSqlMetadataSnapshot:true,sameCoreNote:true,seededOrReplayed:false,originalReceipt:'receipt.json',coreOnly:true};
}
