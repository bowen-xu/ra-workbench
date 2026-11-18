// Original core/runtime_plugins/writing_projects/compile/synctex.rs, Workbench c54f796.
import {join} from 'node:path';
import type {AppStore} from '../../../storage/app-store.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import type {NativePreviewService} from '../../native/index.mts';
import {Binding} from '../context.mts';
import {validateRelativePath} from '../../../scoped-text-files/legacy.mts';
import type {WritingError} from '../../../agent/writing-error.mts';
import type {Domain} from './domain.mts';
import type {Sql} from './resources.mts';
import * as repository from './repository.mts';
import * as io from './synctex-io.mts';
import * as query from './query.mts';
import {task} from './read.mts';
export function floatBits(value:number):bigint{const bytes=Buffer.alloc(8);bytes.writeDoubleLE(value);return bytes.readBigUInt64LE();}
async function paths(store:AppStore,domain:Domain,sql:Sql,id:string){let context;try{await using db=await store.connection();context=await repository.synctexRunContext(sql,db.raw,id);}catch(cause){throw domain.error(cause as WritingError);}try{await io.ensureCurrentInput(store.manuscriptDirectory(),context.manuscriptId,context.inputManifestHash);return [context,await io.runPaths(store.writingCacheDirectory(),id,context.manuscriptId,context.rootPath)] as const;}catch(cause){throw domain.error(cause as WritingError);}}
export async function forward(store:AppStore,domain:Domain,sql:Sql,id:string,path:string,line:number,column:number){if((await domain.call({kind:'validateForward',runId:id,relativePath:path,line})).kind!=='accepted')throw domain.mismatch();try{validateRelativePath(path);}catch(cause){throw domain.error(cause as WritingError);}const [context,locations]=await paths(store,domain,sql,id);return query.forward(domain,{runtimeHome:join(store.writingCacheDirectory(),'toolchain-home'),toolchainJson:context.toolchainJson,snapshot:locations.snapshot,outputDirectory:locations.outputDirectory,pdf:locations.pdf},path,line,column);}
export async function inverse(store:AppStore,domain:Domain,sql:Sql,id:string,page:number,x:number,y:number){if((await domain.call({kind:'validateInverse',runId:id,page,xBits:floatBits(x),yBits:floatBits(y)})).kind!=='accepted')throw domain.mismatch();const [context,locations]=await paths(store,domain,sql,id);return query.inverse(domain,{runtimeHome:join(store.writingCacheDirectory(),'toolchain-home'),toolchainJson:context.toolchainJson,snapshot:locations.snapshot,outputDirectory:locations.outputDirectory,pdf:locations.pdf},page,x,y);}
export function forwardRuntimeManuscriptSynctex(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string,path:string,line:number,column:number){return task(store.clone(),new Binding(service,catalog,key),(store,domain,sql)=>forward(store,domain,sql,id.trim(),path.trim(),line,column));}
export function inverseRuntimeManuscriptSynctex(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string,page:number,x:number,y:number){return task(store.clone(),new Binding(service,catalog,key),(store,domain,sql)=>inverse(store,domain,sql,id.trim(),page,x,y));}
