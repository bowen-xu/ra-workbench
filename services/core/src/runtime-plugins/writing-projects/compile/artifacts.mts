// Original core/runtime_plugins/writing_projects/compile/artifacts.rs, Workbench c54f796.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {AppStore} from '../../../storage/app-store.mts';
import {WritingError} from '../../../agent/writing-error.mts';
import type {CompileManager} from '../../../compile-activity.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import type {NativePreviewService} from '../../native/index.mts';
import {Binding} from '../context.mts';
import {manuscriptSourceDirectory} from '../../../scoped-text-files/legacy.mts';
import type {Sql} from './resources.mts';
import {sourceManifestHash} from './snapshot.mts';
import {runInputContext,pdfObjectPath,requestCancellation} from './repository.mts';
import {task} from './read.mts';
export async function current(store:AppStore,sql:Sql,runId:string):Promise<boolean>{try{let context;{await using db=await store.connection();context=await runInputContext(sql,db.raw,runId);}const source=await manuscriptSourceDirectory(store.manuscriptDirectory(),context.manuscriptId);return await sourceManifestHash(source)===context.inputHash;}catch(cause){throw WritingError.from(cause);}}
export async function pdf(store:AppStore,sql:Sql,runId:string):Promise<Buffer>{try{await using content=await store.contentRead();let relativePath;{await using db=await store.connection();relativePath=await pdfObjectPath(sql,db.raw,runId);}const bytes=await readFile(join(store.contentDirectory(),relativePath));if(!bytes.subarray(0,5).equals(Buffer.from('%PDF-')))throw new WritingError('Process','编译产物不是有效 PDF');return bytes;}catch(cause){throw WritingError.from(cause);}}
export async function cancel(store:AppStore,sql:Sql,manager:CompileManager,runId:string):Promise<void>{try{{await using db=await store.connection();await requestCancellation(sql,db.raw,runId);}await manager.cancel(runId);}catch(cause){throw WritingError.from(cause);}}
export function isRuntimeManuscriptCompileCurrent(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string){return task(store.clone(),new Binding(service,catalog,key),async(store,domain,sql)=>{try{return await current(store,sql,id.trim());}catch(cause){throw domain.error(cause as WritingError);}});}
export function readRuntimeManuscriptCompilePdf(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string){return task(store.clone(),new Binding(service,catalog,key),async(store,domain,sql)=>{try{return await pdf(store,sql,id.trim());}catch(cause){throw domain.error(cause as WritingError);}});}
export function cancelRuntimeManuscriptCompile(store:AppStore,manager:CompileManager,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string){return task(store.clone(),new Binding(service,catalog,key),async(store,domain,sql)=>{try{return await cancel(store,sql,manager,id.trim());}catch(cause){throw domain.error(cause as WritingError);}});}
