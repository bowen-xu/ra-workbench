// Original fixed node/relation row codecs and ordered result collection.
import type {RelationAssertion,RelationNodeKindV1,RelationSearchPlanV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/relation';
import type {RelationNodeSummary} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/models';
import {rustTrim} from '@research-assistant/workbench-backend-sdk/rust-values';
import type {Connection} from '../../../storage/connection.mts';
import {KnowledgeSql,promoted} from '../index.mts';
import {row,rows,required,text,optionalText,integer} from '../read.mts';
export function nodeFromRow(r:readonly unknown[],kind:RelationNodeKindV1):RelationNodeSummary{return{kind,id:text(r,0),label:text(r,1),detail:text(r,2)};}
export function readRelation<P>(db:Connection,sql:KnowledgeSql,id:string):Promise<RelationAssertion>{return promoted(async()=>{const r=required(await row(db,sql,'relation-manual-read.v1.sql',[id]));return{id:text(r,0),projectId:optionalText(r,1),projectTitle:optionalText(r,2),subject:{kind:text(r,3),id:text(r,4),label:text(r,5),detail:''},predicateKind:text(r,6),object:{kind:text(r,7),id:text(r,8),label:text(r,9),detail:''},scopeNote:text(r,10),provenanceKind:text(r,11),epistemicRole:text(r,12),revision:integer(r,13),evidenceCount:integer(r,14),createdAt:text(r,15),updatedAt:text(r,16)};});}
export function listRelations<P>(db:Connection,sql:KnowledgeSql,projectId:string|null):Promise<RelationAssertion[]>{return promoted(async()=>{const ids=(await rows(db,sql,'relation-manual-list.v1.sql',[projectId])).map(r=>text(r,0)),result:RelationAssertion[]=[];for(const id of ids)result.push(await readRelation(db,sql,id));return result;});}
export function searchNodes<P>(db:Connection,sql:KnowledgeSql,query:string,plan:RelationSearchPlanV1):Promise<RelationNodeSummary[]>{return promoted(async()=>{const nodes:RelationNodeSummary[]=[];for(const kind of plan.kinds)nodes.push(...(await rows(db,sql,'relation-node-search-'+kind+'.v1.sql',[rustTrim(query)])).map(r=>nodeFromRow(r,kind)));nodes.length=Math.min(nodes.length,Number(plan.finalLimit));return nodes;});}
