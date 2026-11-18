// Original relation preflight before BEGIN and writes on the existing review transaction.
import {randomUUID,createHash} from 'node:crypto';
import type {Connection} from '../../storage/connection.mts';
import {AiError} from '../../ai/error.mts';
import {KnowledgeError} from '../../ai/knowledge-contracts.mts';
import type {RelationAssertion,RelationAssertionDraft,RelationNodeRef} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/relation';
import {observeRelationDraft,RelationAssertionSerde} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/relation';
import {RelationNodeSummarySerde,type RelationNodeSummary} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/models';
import {rustTrim} from '@research-assistant/workbench-backend-sdk/rust-values';
import {KnowledgeIo,KnowledgeSql,PromotionError,promoted,type KnowledgePolicy} from './index.mts';
import {checkedDecision} from './validation.mts';
import {row,first,required,boolean,execute} from './read.mts';
import {readRelation,nodeFromRow} from './relation/read.mts';
export {readRelation,listRelations,searchNodes} from './relation/read.mts';
export interface PreparedRelation{subject:RelationNodeSummary;object:RelationNodeSummary;current:RelationAssertion|null}
export function prepareRelation<P>(db:Connection,sql:KnowledgeSql,policy:KnowledgePolicy<P>,draft:RelationAssertionDraft):Promise<PreparedRelation>{return promoted(async()=>{
  checkedDecision(policy.decide(0n,{kind:'relationDraft',facts:observeRelationDraft(draft)}));
  const subject=await resolveNode(db,sql,policy,1n,draft.subject),object=await resolveNode(db,sql,policy,2n,draft.object);
  checkedDecision(policy.decide(3n,{kind:'relationEndpoints',same:subject.kind===object.kind&&subject.id===object.id,subjectSha256:nodeHash(subject),objectSha256:nodeHash(object)}));
  if(draft.projectId!==null&&!boolean(first(await row(db,sql,'knowledge-promotion-project-exists.v1.sql',[draft.projectId])),0))throw new KnowledgeError('NotFound');
  if(draft.anchorId!==null&&!boolean(first(await row(db,sql,'knowledge-promotion-anchor-exists.v1.sql',[draft.anchorId])),0))throw new KnowledgeError('NotFound');
  const current=draft.id===null?null:await readRelation(db,sql,draft.id);let currentSha256=null;try{if(current!==null)currentSha256=Array.from(createHash('sha256').update(RelationAssertionSerde.encode(current)).digest());}catch(cause){throw new KnowledgeError('InvalidInput',String(cause));}
  const decision=policy.decide(4n,{kind:'relationRevision',currentRevision:current?.revision??null,expectedRevision:draft.expectedRevision,currentSha256});if(decision.kind!=='relationRevision')throw new PromotionError<P>('Failed',new AiError('TemporaryUnavailable'));const rejection=decision.rejection;if(rejection?.kind==='newExpectedRevision')throw new KnowledgeError('InvalidInput','新建关系不能指定现有 revision');if(rejection?.kind==='missingExpectedRevision')throw new KnowledgeError('InvalidInput','修改关系必须提供 expectedRevision');if(rejection?.kind==='conflict')throw new KnowledgeError('RevisionConflict',rejection.currentRevision);
  return{subject,object,current};
});}
function nodeHash(node:RelationNodeSummary){try{return Array.from(createHash('sha256').update(RelationNodeSummarySerde.encode(node)).digest());}catch(cause){throw new KnowledgeError('InvalidInput',String(cause));}}
async function resolveNode<P>(db:Connection,sql:KnowledgeSql,policy:KnowledgePolicy<P>,ordinal:bigint,node:RelationNodeRef){const decision=policy.decide(ordinal,{kind:'relationNode',nodeKind:[...node.kind].slice(0,64).join(''),idIsEmpty:rustTrim(node.id)==='',idBytes:BigInt(Buffer.byteLength(node.id))});if(decision.kind!=='relationNode')throw new PromotionError<P>('Failed',new AiError('TemporaryUnavailable'));if('Err'in decision.result)throw new KnowledgeError('InvalidInput',decision.result.Err);const kind=decision.result.Ok;return nodeFromRow(required(await row(db,sql,'relation-node-read-'+kind+'.v1.sql',[node.id])),kind);}
export async function writeRelation<P>(self:KnowledgeIo<P>,draft:RelationAssertionDraft,prepared:PreparedRelation){const id=draft.id??randomUUID(),current=prepared.current,revision=current===null?1n:current.revision+1n,subject=prepared.subject,object=prepared.object,scopeNote=rustTrim(draft.scopeNote),args=[id,draft.projectId,subject.kind,subject.id,subject.label,draft.predicateKind,object.kind,object.id,object.label,scopeNote];if(current!==null){const updated=await execute(self.db,self.sql,'relation-manual-update.v1.sql',[...args,revision,current.revision]);if(updated!==1n)throw new KnowledgeError('RevisionConflict',(await readRelation(self.db,self.sql,id)).revision);}else await execute(self.db,self.sql,'relation-manual-insert.v1.sql',args);const provenanceKind=current?.provenanceKind??'human_original',snapshot={id,projectId:draft.projectId,subject:{kind:subject.kind,id:subject.id,label:subject.label},predicateKind:draft.predicateKind,object:{kind:object.kind,id:object.id,label:object.label},scopeNote,provenanceKind,epistemicRole:'assertion',revision};await self.saveRevision('relation_assertion',id,revision,snapshot,'human',draft.changeReason??(current!==null?'manual_edit':'manual_create'));if(draft.anchorId!==null&&draft.evidenceStance!==null)await execute(self.db,self.sql,'relation-manual-evidence-insert.v1.sql',[randomUUID(),id,draft.anchorId,draft.evidenceStance,rustTrim(draft.evidenceRationale??'')]);return id;}
