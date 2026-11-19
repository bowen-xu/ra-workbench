// Original core/runtime_plugins/writing_projects/compile/read.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {AppStore} from '../../../storage/app-store.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import {NativeHostError,type NativePreviewService,type ProjectOperation} from '../../native/index.mts';
import {Binding} from '../context.mts';
import {failure} from '../index.mts';
import {WritingError} from '../../../agent/writing-error.mts';
import type {CompileRun} from '@research-assistant/workbench-backend-sdk/writing-compile';
import {Domain} from './domain.mts';
import type {Sql} from './resources.mts';
import * as repository from './repository.mts';
import {inspect} from './tools.mts';
import {DataError} from '../../../data-interface/error.mts';
import {StorageError} from '../../../storage/error.mts';
export async function connection(store:AppStore,domain:Domain){try{return await store.connection();}catch(cause){throw domain.error(cause instanceof DataError?new StorageError('DataInterface',cause.message,cause):cause);}}
export function task<T>(store:AppStore,binding:Binding,action:(store:AppStore,domain:Domain,sql:Sql)=>Promise<T>):Promise<T>{return taskWithOperation(store,binding,(store,domain,sql)=>action(store,domain,sql));}
export async function taskWithOperation<T>(store:AppStore,binding:Binding,action:(store:AppStore,domain:Domain,sql:Sql,operation:ProjectOperation)=>Promise<T>):Promise<T>{let operation;try{operation=await binding.service.projectOperation(binding.packageKey);}catch(cause){if(cause instanceof NativeHostError)throw cause;throw failure('plugin_host_call_failed','写作编译读取等待未完成。',binding.packageKey);}using lifetime=operation;try{const domain=new Domain(binding),sql=await domain.resources();return await action(store,domain,sql,operation);}catch(cause){if(cause instanceof NativeHostError)throw cause;throw failure('storage_error','写作编译读取任务未完成。',binding.packageKey);}}
type ReadRun={kind:'Run'|'Latest'|'LatestPdf';id:string};
async function read(store:AppStore,binding:Binding,request:ReadRun):Promise<CompileRun|null>{return task(store,binding,async(store,domain,sql)=>{let run:CompileRun|null;try{await using db=await connection(store,domain);run=request.kind==='Run'?await repository.getRun(sql,db.raw,request.id.trim()):request.kind==='Latest'?await repository.latestRun(sql,db.raw,request.id.trim()):await repository.latestPdfRun(sql,db.raw,request.id.trim());}catch(cause){throw domain.error(cause);}return run===null?null:domain.run(run);});}
export async function detect(store:AppStore,domain:Domain){let checkedAt:string;try{await using db=await connection(store,domain);const row=await db.raw.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as checked_at");if(row===undefined)throw new WritingError('Database',new Error('QueryReturnedNoRows'));if(typeof row.checked_at!=='string')throw new WritingError('Database',new Error('Invalid column type'));checkedAt=row.checked_at;}catch(cause){throw domain.error(cause);}const tools=await inspect(store.writingCacheDirectory()+'/toolchain-home'),decision=await domain.call({phase:'projectToolchain',tools,checkedAt});if(decision.kind!=='toolchain'||!isDeepStrictEqual(decision.toolchain.tools,tools)||decision.toolchain.checkedAt!==checkedAt)throw domain.mismatch();return decision.toolchain;}
export function detectRuntimeLatexToolchain(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string){return task(store.clone(),new Binding(service,catalog,key),(store,domain)=>detect(store,domain));}
export async function getRuntimeManuscriptCompileRun(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string):Promise<CompileRun>{const result=await read(store.clone(),new Binding(service,catalog,key),{kind:'Run',id});if(result===null)throw failure('plugin_host_response_mismatch','写作编译读取缺少运行记录。',key);return result;}
export function getLatestRuntimeManuscriptCompileRun(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string){return read(store.clone(),new Binding(service,catalog,key),{kind:'Latest',id});}
export function getLatestPdfRuntimeManuscriptCompileRun(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string){return read(store.clone(),new Binding(service,catalog,key),{kind:'LatestPdf',id});}
