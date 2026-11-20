import {integer as sqlInteger} from '../../storage/sql-values.mts';
// Original nal_mutation_check.rs: all seven mutations and full real SQL readback.
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {NalStateSerde,type NalState,type NalStatement,type NalTerm} from '@research-assistant/workbench-backend-sdk/nal-state';
import {NalAnnotationSerde,type NalAnnotation} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import {NalMutationSerde,type NalMutation} from '@research-assistant/workbench-backend-sdk/nal-mutation';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import * as fixture from './nal-bootstrap-check/fixture.mts';
import * as readback from './nal-bootstrap-check/readback.mts';
import * as failures from './nal-mutation-check/failures.mts';
import * as cold from './nal-mutation-check/reopen.mts';
export const ENDPOINT='bootstrap-endpoint',RETAINED_ANNOTATION='mutation-retained-note';
export const term=(id:string):NalTerm=>({kind:'concept',id});
export const paper=():NalTerm=>({kind:'paper',id:'bootstrap-paper'});
const product=(terms:readonly NalTerm[]):NalTerm=>({kind:'product',terms});
export const statement=(id:string,subject:NalTerm,predicate:NalTerm):NalStatement=>({id,subject,predicate,origin:'human'});
const annotation=(id:string,targetKind:string,targetId:string,notePageId:string):NalAnnotation=>({id,targetKind,targetId,notePageId});
export async function read(store:AppStore,service:LiteratureTraceService,key:string):Promise<NalState>{return service.readNalBootstrap(store.sharedAgentConnection(),key);}
class Checks{
  steps:JsonValue[]=[];
  constructor(readonly store:AppStore,readonly service:LiteratureTraceService,readonly key:string,readonly note:string,readonly document:JsonValue,public state:NalState){}
  async apply(name:string,mutation:NalMutation,delta:bigint):Promise<void>{
    const before=this.state.revision,state=await this.service.mutateNalNetwork(this.store.sharedAgentConnection(),this.key,structuredClone(mutation),before);
    // Actual concept soft-delete also runs the deployed nal_concept_updated trigger.
    if(state.revision!==before+delta||!rustEqual(await fixture.note(this.store,this.note),this.document)||await readback.scalar(this.store,'select count(*) from note_pages')!==1n)throw new Error(`synthetic mutation ${name} changed its original revision/Core Note contract`);
    this.steps.push({name,mutation:decodeJsonValue(NalMutationSerde.encode(mutation)),beforeRevision:before,afterRevision:state.revision,expectedDelta:delta,sameCoreNote:true});this.state=state;
  }
}
export async function run(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
  const startup=await failures.startup(store,service,key),survivor=startup.state.concepts.find(c=>c.label==='Synthetic collection B')?.id;
  if(!survivor)throw new Error('synthetic imported survivor missing');
  const faultResults=[...startup.failures,...await failures.orderedAndFinal(store,service,key,startup.state,survivor)];
  if(!rustEqual(await fixture.note(store,startup.note),startup.document)||!rustEqual(await readback.metadata(store),startup.metadata))throw new Error('failed mutations changed the actual SQL metadata or original Core Note');
  const queuedAfterStartup=Atomics.load(startup.queue,0),check=new Checks(store,service,key,startup.note,startup.document,startup.state);
  await check.apply('relation kind',{kind:'set_concept_kind',conceptId:ENDPOINT,conceptKind:'relation'},1n);
  if(!check.state.concepts.some(c=>c.id===ENDPOINT&&c.conceptKind==='relation'))throw new Error('SetConceptKind did not preserve the original relation role');
  for(const enabled of [true,true,false,false]){
    await check.apply('transitivity including no-ops',{kind:'set_transitivity',relationConceptId:ENDPOINT,enabled},1n);
    const matching=check.state.rules.filter(r=>r.relationConceptId===ENDPOINT);
    if(enabled&&(matching.length!==1||matching[0]!.kind!=='transitive'||matching[0]!.id!=='transitive:bootstrap-endpoint')||!enabled&&matching.length!==0)throw new Error('transitivity rule identity or no-op semantics changed');
  }
  const original=statement('mutation-original-expression',term(survivor),term(survivor));
  await check.apply('add expression',{kind:'add_statements',statements:[original]},1n);
  const statementsBefore=structuredClone(check.state.statements);
  await check.apply('duplicate expression keeps original id',{kind:'add_statements',statements:[statement('mutation-ignored-caller-id',term(survivor),term(survivor))]},1n);
  if(!rustEqual(check.state.statements,statementsBefore)||!check.state.statements.some(s=>rustEqual(s,original)))throw new Error('duplicate expression replaced the original statement identity');
  const statementLink=annotation('mutation-statement-note','statement',original.id,startup.note);
  await check.apply('link statement',{kind:'link_annotation',annotation:statementLink},1n);
  if(!check.state.annotations.some(a=>rustEqual(a,statementLink)))throw new Error('statement annotation missing');
  await check.apply('delete statement cascades annotation',{kind:'delete_statement',id:original.id},1n);
  if(check.state.statements.some(s=>s.id===original.id)||check.state.annotations.some(a=>a.id===statementLink.id))throw new Error('DeleteStatement did not cascade the original annotation');
  const retained=annotation(RETAINED_ANNOTATION,'concept',survivor,startup.note);
  await check.apply('link concept',{kind:'link_annotation',annotation:retained},1n);
  const linked=structuredClone(check.state.annotations);
  await check.apply('exact repeated link',{kind:'link_annotation',annotation:retained},1n);
  if(!rustEqual(check.state.annotations,linked))throw new Error('repeated link changed original annotation identity');
  for(let i=0;i<2;i++){
    await check.apply('unlink including absent no-op',{kind:'unlink_annotation',id:retained.id},1n);
    if(check.state.annotations.some(a=>a.id===retained.id))throw new Error('UnlinkAnnotation retained its target');
  }
  await check.apply('retain final annotation',{kind:'link_annotation',annotation:retained},1n);
  const nested=statement('mutation-nested-reference',product([term(survivor),product([term(ENDPOINT),term(survivor)])]),term(survivor)),relation=statement('mutation-endpoint-relation',product([term(survivor),term(ENDPOINT)]),term(ENDPOINT));
  await check.apply('nested concept references',{kind:'add_statements',statements:[nested,relation]},1n);
  await check.apply('rule for deleted concept',{kind:'set_transitivity',relationConceptId:ENDPOINT,enabled:true},1n);
  const deletedLink=annotation('mutation-deleted-concept-note','concept',ENDPOINT,startup.note);
  await check.apply('annotation for deleted concept',{kind:'link_annotation',annotation:deletedLink},1n);
  // Original concept/term triggers already supply the FTS row; never insert a spare.
  if(await readback.scalar(store,"select count(*) from concept_search where concept_id='bootstrap-endpoint'")!==1n)throw new Error('synthetic endpoint must have one original FTS row');
  const db=await store.connection();let matching:bigint;
  try{const row=await db.raw.get("select count(*) as count from concept_search s join concepts c on c.id=s.concept_id\n         join concept_terms ct on ct.concept_id=c.id and ct.relation_kind='preferred'\n         join terms t on t.id=ct.term_id\n         where c.id=?1 and c.deleted_at is null and s.terms=t.text\n         and t.id='bootstrap-endpoint-term' and t.text='Synthetic original endpoint'\n         and s.label=c.label and c.label='Synthetic original endpoint'\n         and s.explanation=c.explanation and c.explanation='Synthetic original explanation'\n         and s.qualifiers=trim(c.disambiguation||' '||c.domain||' '||c.tradition||' '||c.period)",[ENDPOINT]);if(row===undefined)throw new Error('Query returned no rows');matching=sqlInteger(row.count);}finally{await db.close();}
  if(matching!==1n)throw new Error('original FTS row differs from the actual synthetic endpoint/term');
  const beforeDelete=await readback.snapshot(store);
  await check.apply('soft delete cascades references',{kind:'delete_concept',id:ENDPOINT},2n);
  const afterDelete=await readback.snapshot(store);
  if(check.state.concepts.some(c=>c.id===ENDPOINT)||check.state.statements.some(s=>[nested.id,relation.id,fixture.REPAIR].includes(s.id))||check.state.annotations.some(a=>a.id===deletedLink.id||a.id==='bootstrap-repair-note')||check.state.rules.some(r=>r.relationConceptId===ENDPOINT)||await readback.scalar(store,"select deleted_at is not null from concepts where id='bootstrap-endpoint'")!==1n||await readback.scalar(store,"select count(*) from concept_search where concept_id='bootstrap-endpoint'")!==0n||await readback.scalar(store,"select kind='relation' from nal_concept_kinds where concept_id='bootstrap-endpoint'")!==1n)throw new Error('concept deletion did not retain physical role/history while cascading nested references and FTS');
  for(const table of ['terms','concept_terms','research_object_revisions','semantic_representations','embedding_spaces','embedding_index_generations','embedding_records','embedding_outbox_jobs','note_pages','note_blocks','note_revisions'])if(!rustEqual((beforeDelete as Record<string,JsonValue>)[table],(afterDelete as Record<string,JsonValue>)[table]))throw new Error(`concept deletion changed retained synthetic metadata table ${table}`);
  const protectedStatements=check.state.statements.filter(s=>contains(s.subject,fixture.PLACEHOLDER)||contains(s.predicate,fixture.PLACEHOLDER));
  if(protectedStatements.length!==1)throw new Error('expected one original placeholder protection statement');
  await check.apply('remove final protection without post-mutation cleanup',{kind:'delete_statement',id:protectedStatements[0]!.id},1n);
  if(!check.state.concepts.some(c=>c.id===fixture.PLACEHOLDER))throw new Error('mutation incorrectly ran cleanup after removing the last protection');
  const beforeCleanup=structuredClone(check.state),finalState=await read(store,service,key);
  if(finalState.revision!==beforeCleanup.revision+1n||finalState.concepts.some(c=>c.id===fixture.PLACEHOLDER)||!rustEqual(finalState.annotations,[retained])||!rustEqual(await fixture.note(store,startup.note),startup.document)||!rustEqual(await readback.metadata(store),startup.metadata)||Atomics.load(startup.queue,0)!==queuedAfterStartup)throw new Error('explicit next read cleanup changed original Note/metadata/queue/annotation semantics');
  const snapshot=await readback.snapshot(store);
  if(!rustEqual(await read(store,service,key),finalState)||!rustEqual(await readback.snapshot(store),snapshot))throw new Error('completed final read wrote or changed the frozen result');
  return{state:decodeJsonValue(NalStateSerde.encode(finalState)),sqlSnapshot:snapshot,metadata:startup.metadata,noteId:startup.note,noteDocument:startup.document,annotation:decodeJsonValue(NalAnnotationSerde.encode(retained)),steps:check.steps,failures:faultResults,allSevenOriginalVariants:true,sameCoreNoteThroughout:true,noPostMutationCleanup:true,explicitReadCleaned:true,wholeRollbackSnapshotsCompared:true,actualMetadataCompared:true,startupQueueInsertAttemptsPerCall:8n,noFurtherQueueInsertAttempts:true,coreOnly:true};
}
function contains(value:NalTerm,target:string):boolean{switch(value.kind){case'concept':return value.id===target;case'product':return value.terms.some(t=>contains(t,target));case'paper':return false;}}
export async function reopen(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{return cold.run(store,service,key,directory);}
