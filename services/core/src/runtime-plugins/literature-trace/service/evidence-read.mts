import {traceRuntimeError} from '../service-error.mts';
// Original fixed evidence read groups retain Core's connection and DOI lifetime; no Native call or write permission.
import {randomUUID} from 'node:crypto';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {DataError} from '../../../data-interface/error.mts';
import * as evidence from '../../literature-evidence/index.mts';
import {EvidenceReadError,EvidenceReadSql,type EvidenceReadRequest,type EvidenceReadResult} from '../../literature-evidence/index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
async function worker<T>(run:()=>Promise<T>,unsettled:()=>NativeHostError):Promise<T>{const task=new OwnedTask(async()=>{try{return{Ok:await run()} as const;}catch(cause){if(cause instanceof NativeHostError)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch{throw unsettled();}if('Err'in result)throw result.Err;return result.Ok;}
export async function evidenceRead(self:LiteratureTraceService,database:SharedDatabase,key:string,request:EvidenceReadRequest):Promise<EvidenceReadResult>{const operation=randomUUID();try{return await worker(async()=>{self.available();const lifetime=await self.doiOperations.read();try{self.available();return await worker(async()=>{const accepted=await package_.acceptEvidenceRead(self.catalog,key);let sql;try{sql=await EvidenceReadSql.load(self.catalog,accepted);}catch(cause){throw traceRuntimeError(cause);}let db;try{db=await database.lock();}catch(cause){throw ownerError(cause);}try{try{return await evidence.execute(sql,db.raw,request);}catch(cause){if(cause instanceof EvidenceReadError)throw cause.native();throw cause;}}finally{await db.close();}},()=>LiteratureTraceService.error('db_query_worker_failed','证据查询工作线程未完成。'));}finally{lifetime.release();}},()=>LiteratureTraceService.error('db_query_worker_failed','证据查询操作未完成。'));}catch(cause){if(!(cause instanceof NativeHostError))throw cause;cause.packageKey=key;cause.operationId=operation;throw cause;}}
function ownerError(cause: unknown){if (!(cause instanceof DataError)) throw cause; if(cause.kind==='Sql')return new EvidenceReadError('Database',cause.cause).native();const code=cause.kind==='Unavailable'?'DATA_RUNTIME_UNAVAILABLE':cause.kind==='Pair'?'DATA_RUNTIME_PAIR_INVALID':cause.kind==='Log'?'DATA_RUNTIME_LOG':'DATA_RUNTIME_ADMISSION';return LiteratureTraceService.error('storage_error',`证据数据拥有者未就绪：${code}`);}
