// Original reconciliation run and generation-record queries.
import {randomUUID} from 'node:crypto';
import {decodeNamespace,type ReconciliationCounts,type ReconciliationGeneration,type ReconciliationRecord,type ReconciliationSummary} from '@research-assistant/workbench-backend-sdk/semantic-index';
import type {Connection} from '../../storage/connection.mts';
import {SemanticIndexError} from '../../ai/knowledge-contracts.mts';
import {IndexRun,readRow,readRows,write,text,integer,optionalText} from './decisions.mts';
import {IndexSql as S} from './resources.mts';
import {Error} from './failure.mts';
export async function beginRun(run:IndexRun,db:Connection){const id=randomUUID();await write(run,db,S.ReconciliationRepositoryBeginRun1,[id]);return id;}
export async function loadGenerations(run:IndexRun,db:Connection):Promise<ReconciliationGeneration[]>{const tuples=await readRows(run,db,S.ReconciliationRepositoryLoadGenerations1,[],r=>[text(r,0),text(r,1),text(r,2),integer(r,3)] as const,false),generations:ReconciliationGeneration[]=[];for(const[id,namespace,path,dimension]of tuples){const records=await loadRecords(run,db,id),parsed=parseNamespace(namespace);if(dimension<0n||dimension>18446744073709551615n)throw Error.fromSemantic(new SemanticIndexError('InvalidInput','向量维度无效'));generations.push({records,namespace:parsed,relativeDatabasePath:path,dimension});}return generations;}
export async function markStale(run:IndexRun,db:Connection,record:ReconciliationRecord){await write(run,db,S.ReconciliationRepositoryMarkStaleAndQueue1,[record.recordId]);}
export async function finishRun(run:IndexRun,db:Connection,id:string,status:string,counts:ReconciliationCounts,code:string|null){await write(run,db,S.ReconciliationRepositoryFinishRun1,[id,status,counts.checked,counts.missing,counts.orphan,counts.repaired,code]);}
function loadRecords(run:IndexRun,db:Connection,id:string){return readRows(run,db,S.ReconciliationRepositoryLoadRecords1,[id],r=>({recordId:text(r,0),representationId:text(r,1),lanceRowId:text(r,2),inputSha256:text(r,3),status:text(r,4)}),false);}
function parseNamespace(value:string){try{return decodeNamespace(value);}catch(cause){if(!(cause instanceof globalThis.Error))throw cause;throw Error.fromSemantic(new SemanticIndexError('InvalidInput',cause.message));}}
export async function getSummary(run:IndexRun,db:Connection,id:string):Promise<ReconciliationSummary>{const summary=await readRow(run,db,S.ReconciliationRepositoryGetSummary1,[id],r=>({runId:text(r,0),status:text(r,1),checkedCount:integer(r,2),missingCount:integer(r,3),orphanCount:integer(r,4),repairedCount:integer(r,5),errorCode:optionalText(r,6),startedAt:text(r,7),finishedAt:optionalText(r,8)}),false);if(summary===undefined)throw Error.fromSemantic(new SemanticIndexError('InvalidInput','找不到 reconciliation run'));return summary;}
