// Original core/runtime_plugins/writing_projects/compile/repository.rs, Workbench c54f796.
import {randomUUID} from 'node:crypto';
import type {BindValue} from '@appthreat/sqlite3';
import type {Connection} from '../../../storage/connection.mts';
import {WritingError} from '../../../agent/writing-error.mts';
import type {CompileRun,CompileDiagnostic,CompileArtifact} from '@research-assistant/workbench-backend-sdk/writing-compile';
import type {SynctexRunContext} from '../../../agent/writing-compile-contracts.mts';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import {OwnedTransaction} from '../../../hbs-storage/boundary.mts';
import type {Sql} from './resources.mts';
export type {SynctexRunContext};
export interface CompileCompletion {status:string;inputHash:string;toolchainJson:string;rawOutput:string;exitCode:number|null;diagnostics:readonly CompileDiagnostic[];pdf:StoredPdf|null;log:CacheArtifact|null;synctex:CacheArtifact|null}
export interface RunInputContext{manuscriptId:string;inputHash:string}
export interface StoredPdf{sha256:string;objectRelativePath:string;byteSize:bigint}
export interface CacheArtifact{relativePath:string;byteSize:bigint}
type Row=readonly unknown[];
function isSqlFailure(cause:unknown):cause is Error&{errno:number;code:string}{return cause instanceof Error&&'errno' in cause&&typeof cause.errno==='number'&&'code' in cause&&typeof cause.code==='string'&&cause.code.startsWith('SQLITE_');}
function databaseFailure(cause:unknown):WritingError{if(!isSqlFailure(cause))throw cause;return new WritingError('Database',cause);}
function column(index:number):WritingError{return new WritingError('Database',new Error('Invalid column type at index '+index));}
function str(row:Row,index:number):string{const value=row[index];if(typeof value!=='string'||!value.isWellFormed())throw column(index);return value;}
function opt(row:Row,index:number):string|null{return row[index]===null?null:str(row,index);}
function int(row:Row,index:number):bigint{const value=row[index];if(typeof value!=='bigint')throw column(index);return toI64(value);}
function i32(row:Row,index:number):number{const value=int(row,index);if(value< -2147483648n||value>2147483647n)throw new WritingError('Database',new Error('Integer out of range at index '+index));return Number(value);}
/** Decode each row before advancing; query_row stops after the first result. */
async function rows<Value>(db:Connection,sql:string,args:readonly BindValue[],decode:(row:Row)=>Value,firstOnly=false):Promise<Value[]>{
 const mode=db.integerMode;db.configure('integerMode','bigint');
 try{
  const statement=await db.prepare(sql);
  try{await statement.bind([...args]);const values:Value[]=[];for(;;){const row=await statement.get({rowMode:'array'});if(row===undefined)break;if(!Array.isArray(row))throw column(0);values.push(decode(row));if(firstOnly)break;}return values;}
  finally{try{await statement.finalize();}catch(cause){if(!isSqlFailure(cause))throw cause;}}
 }catch(cause){if(cause instanceof WritingError)throw cause;throw databaseFailure(cause);}
 finally{db.configure('integerMode',mode);}
}
async function first<Value>(db:Connection,sql:string,args:readonly BindValue[],decode:(row:Row)=>Value,missing:'ManuscriptNotFound'|'CompileRunNotFound'|'SynctexUnavailable'):Promise<Value>{const value=(await rows(db,sql,args,decode,true))[0];if(value===undefined)throw new WritingError(missing);return value;}
async function write(db:Connection,sql:string,args:readonly BindValue[]):Promise<bigint>{try{return BigInt((await db.run(sql,[...args])).changes);}catch(cause){throw databaseFailure(cause);}}
export async function createRun(sql:Sql,db:Connection,manuscriptId:string,engine:string):Promise<CompileRun>{
 const root=await first(db,sql.get('project-compile-root.v1.sql'),[manuscriptId],row=>str(row,0),'ManuscriptNotFound'),id=randomUUID();
 try{await db.run(sql.get('project-compile-create.v1.sql'),[id,manuscriptId,engine,root]);}catch(cause){if(isSqlFailure(cause)&&(cause.errno&255)===19)throw new WritingError('CompileAlreadyRunning');throw databaseFailure(cause);}
 return getRun(sql,db,id);
}
export async function markRunning(sql:Sql,db:Connection,id:string):Promise<void>{if(await write(db,sql.get('project-compile-running.v1.sql'),[id])===0n)throw new WritingError('CompileRunNotFound');}
export async function requestCancellation(sql:Sql,db:Connection,id:string):Promise<void>{if(await write(db,sql.get('project-compile-cancel.v1.sql'),[id])===0n)throw new WritingError('CompileRunNotFound');}
export async function finishRun(sql:Sql,db:Connection,id:string,completion:CompileCompletion):Promise<void>{
 let owned:OwnedTransaction;try{owned=await OwnedTransaction.begin(db);}catch(cause){throw databaseFailure(cause);}await using tx=owned;
 await write(tx.connection,sql.get('project-compile-finish.v1.sql'),[id,completion.status,completion.inputHash,completion.toolchainJson,completion.rawOutput,completion.exitCode]);
 for(const [position,diagnostic]of completion.diagnostics.entries())await write(tx.connection,sql.get('project-compile-diagnostic-insert.v1.sql'),[randomUUID(),id,diagnostic.severity,diagnostic.message,diagnostic.file,diagnostic.line,diagnostic.column,BigInt(position)]);
 if(completion.pdf){const pdf=completion.pdf;await write(tx.connection,sql.get('project-compile-object-insert.v1.sql'),[pdf.sha256,pdf.objectRelativePath,BigInt.asIntN(64,pdf.byteSize)]);await insertArtifact(sql,tx.connection,id,'pdf',pdf.sha256,null,pdf.byteSize);await write(tx.connection,sql.get('project-compile-last-success.v1.sql'),[id]);}
 if(completion.log)await insertArtifact(sql,tx.connection,id,'log',null,completion.log.relativePath,completion.log.byteSize);
 if(completion.synctex)await insertArtifact(sql,tx.connection,id,'synctex',null,completion.synctex.relativePath,completion.synctex.byteSize);
 try{await tx.commit();}catch(cause){throw databaseFailure(cause);}
}
export async function failInternal(sql:Sql,db:Connection,id:string,message:string):Promise<void>{await write(db,sql.get('project-compile-fail.v1.sql'),[id,Array.from(message).slice(0,4000).join('')]);}
export async function getRun(sql:Sql,db:Connection,id:string):Promise<CompileRun>{
 const run=await first<CompileRun>(db,sql.get('project-compile-get.v1.sql'),[id],row=>{const status=str(row,3);return {id:str(row,0),manuscriptId:str(row,1),engine:str(row,2),status,diagnostics:[],artifacts:[],rawOutput:str(row,4),exitCode:row[5]===null?null:i32(row,5),startedAt:opt(row,6),finishedAt:opt(row,7)};},'CompileRunNotFound');
 return {...run,diagnostics:await diagnostics(sql,db,id),artifacts:await artifacts(sql,db,id)};
}
export async function latestRun(sql:Sql,db:Connection,id:string):Promise<CompileRun|null>{const value=(await rows(db,sql.get('project-compile-latest.v1.sql'),[id],row=>str(row,0),true))[0];return value===undefined?null:getRun(sql,db,value);}
export async function latestPdfRun(sql:Sql,db:Connection,id:string):Promise<CompileRun|null>{const value=(await rows(db,sql.get('project-compile-latest-pdf.v1.sql'),[id],row=>str(row,0),true))[0];return value===undefined?null:getRun(sql,db,value);}
export function pdfObjectPath(sql:Sql,db:Connection,id:string):Promise<string>{return first(db,sql.get('project-compile-pdf-path.v1.sql'),[id],row=>str(row,0),'CompileRunNotFound');}
export function synctexRunContext(sql:Sql,db:Connection,id:string):Promise<SynctexRunContext>{return first(db,sql.get('project-compile-synctex-context.v1.sql'),[id],row=>({manuscriptId:str(row,0),rootPath:str(row,1),toolchainJson:str(row,2),inputManifestHash:str(row,3)}),'SynctexUnavailable');}
export function runInputContext(sql:Sql,db:Connection,id:string):Promise<RunInputContext>{return first(db,sql.get('project-compile-input-context.v1.sql'),[id],row=>({manuscriptId:str(row,0),inputHash:str(row,1)}),'CompileRunNotFound');}
async function insertArtifact(sql:Sql,db:Connection,id:string,kind:string,contentSha256:string|null,cacheRelativePath:string|null,byteSize:bigint):Promise<void>{await write(db,sql.get('project-compile-artifact-insert.v1.sql'),[randomUUID(),id,kind,contentSha256,cacheRelativePath,BigInt.asIntN(64,byteSize)]);}
async function diagnostics(sql:Sql,db:Connection,id:string):Promise<CompileDiagnostic[]>{return rows(db,sql.get('project-compile-diagnostics.v1.sql'),[id],row=>({severity:str(row,0),message:str(row,1),file:opt(row,2),line:row[3]===null?null:int(row,3),column:row[4]===null?null:int(row,4)}));}
async function artifacts(sql:Sql,db:Connection,id:string):Promise<CompileArtifact[]>{return rows(db,sql.get('project-compile-artifacts.v1.sql'),[id],row=>({kind:str(row,0),byteSize:int(row,1),contentHash:opt(row,2)}));}
