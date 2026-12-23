import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original controlled catalog, explicit binding and local-origin protocol composition.
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import type {Protocol} from 'electron';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog,RuntimePluginError,type RuntimePluginPackage} from '../runtime-plugins/index.mts';
import {PluginCacheError} from '../runtime-plugins/cache/errors.mts';
import type {CacheValue} from '../runtime-plugins/cache/store.mts';
import {PluginDataService} from '../plugin-data/service.mts';
import {modelTransformSource} from '../plugin-data/model-transforms.mts';
import {pluginToolSource, type PluginToolRunner} from '../agent/plugin-tools.mts';
import {ContextSourceProviders} from '../agent/context-session/source-providers.mts';
import {SessionKindProviders} from '../agent/session-kinds.mts';
import {AiTaskProviders} from '../ai/task-providers.mts';
import {collectSystemDocuments} from '../plugin-data/system-documents.mts';
import {TextResourceProviders} from '../plugin-data/text-resources.mts';
import {ResourceSerde} from '../agent/context-session/sources/contracts.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {declaresPluginData} from '../plugin-data/declaration.mts';
import type {AppStoreSources} from '../storage/index.mts';
import {developmentDataDirectoryOverride} from '../storage/environment.mts';
import {DEVELOPMENT_DATA} from './development-build.mts';
export const DIRECTORY_VARIABLE='RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY';
export interface CoreAsset{bytes:Uint8Array;mimeType:string;cspHeader:string|null;cacheControl?:string}
export interface PluginCacheResourceReader{readByHash(packageKey:string,hash:string):Promise<CacheValue|undefined>}
export interface RuntimePluginPlatform{protocol:Pick<Protocol,'handle'>;resourceDirectory():Promise<string>;appDataDirectory():Promise<string>;resolveAsset(path:string,https:boolean):Promise<CoreAsset|null>;configuredHeaders:HeadersInit|undefined;report(message:string):void}
export interface RuntimeComposition{platform:RuntimePluginPlatform;catalog:RuntimePluginCatalog;pluginData:PluginDataService;pluginCache?:PluginCacheResourceReader;startupPackages?:readonly RuntimePluginPackage[]}
export function configure(platform:RuntimePluginPlatform):RuntimeComposition{const catalog=new RuntimePluginCatalog(process.env[DIRECTORY_VARIABLE]??null),pluginData=new PluginDataService(catalog,{backendEnvironment:(pluginId,{pluginWorkspacesDir})=>({'RESEARCH_ASSISTANT_PLUGIN_DATA':join(pluginWorkspacesDir,pluginId)})}),composition:RuntimeComposition={platform,catalog,pluginData};platform.protocol.handle('ra-workbench-core',request=>response(platform,composition,request));return composition;}
export async function attachBundledPackages(app:RuntimeComposition){if(process.env[DIRECTORY_VARIABLE]===undefined){const directory=join(await app.platform.resourceDirectory(),'plugins');let exists=false;try{await access(directory);exists=true;}catch(cause){if(!(cause instanceof Error&&'code'in cause&&cause.code==='ENOENT'))app.catalog.markSelectionIncomplete();}if(exists)app.catalog.attachBundledRoot(directory);}const dataDirectory=DEVELOPMENT_DATA?developmentDataDirectoryOverride()??await app.platform.appDataDirectory():await app.platform.appDataDirectory();await app.catalog.attachManagedRoot(join(dataDirectory,'plugins'),{deferCollect:true});}
/** Data of the packages selected for this run. A package whose declaration is
 * invalid is reported and left without data; Core still starts. */
export async function attachPluginData(app:Pick<RuntimeComposition,'platform'|'catalog'|'pluginData'>&{startupPackages?:readonly RuntimePluginPackage[]},sources:AppStoreSources):Promise<AppStoreSources>{
  let packages:readonly RuntimePluginPackage[], complete:boolean, discoveryComplete:boolean;
  try{const selected=await app.catalog.discoverSelection();packages=selected.listing.packages;complete=selected.complete;discoveryComplete=selected.complete;app.startupPackages=packages;}catch(cause){app.platform.report(`插件数据未准备：${String(cause)}`);return {...sources,pluginDataSelectionComplete:false,pluginIdentitySelectionComplete:false,pluginDataSelectionConflicts:[],modelTransforms:modelTransformSource([],false,request=>app.pluginData.runModelTransform(request)),sessionKindInventory:Object.freeze({complete:false,conflicts:Object.freeze([])})};}
  const identities=new Set<string>(),identityConflicts=new Set<string>();let identitiesComplete=true;
  for(const package_ of packages){const id=isJsonObject(package_.manifest)?package_.manifest.id:undefined;
    if(typeof id!=='string'||!/^[a-z][a-z0-9_-]*$/u.test(id)){identitiesComplete=false;continue;}
    if(identities.has(id))identityConflicts.add(id);else identities.add(id);}
  const loadedDeclarations=await Promise.all(packages.map(async package_=>{
    if(!declaresPluginData(package_)){if(isJsonObject(package_.manifest)&&package_.manifest.agent!==undefined)return {kind:'incomplete' as const};return {kind:'skip' as const};}
    try{const data=await app.pluginData.declaration(package_.packageKey,package_,{lazyResources:true});return data!==undefined?{kind:'data' as const,data}:{kind:'incomplete' as const};}
    catch(cause){return {kind:'error' as const,packageKey:package_.packageKey,cause};}
  }));
  const pluginData=[];
  for(const item of loadedDeclarations){
    if(item.kind==='data')pluginData.push(item.data);
    else if(item.kind==='incomplete')complete=false;
    else if(item.kind==='error'){complete=false;app.platform.report(`插件数据声明无效 [${item.packageKey}]：${item.cause instanceof Error?item.cause.message:String(item.cause)}`);}
  }
  // The same packages' Agent tools and context sources reach sessions through the store.
  const modelTransforms=modelTransformSource(pluginData,complete,request=>app.pluginData.runModelTransform(request));
  // Preserve existing source behavior, but never attest an inherited list as
  // the result of this discovery when no package data was discovered here.
  const emptyWithoutInherited=(sources.pluginData?.length??0)===0;
  if(pluginData.length===0)return {...sources,pluginDataSelectionComplete:complete&&identitiesComplete&&emptyWithoutInherited,pluginIdentitySelectionComplete:discoveryComplete&&identitiesComplete&&emptyWithoutInherited,pluginDataSelectionConflicts:[...identityConflicts],modelTransforms,sessionKindInventory:Object.freeze({complete,conflicts:Object.freeze([])})};
  const run:PluginToolRunner=call=>app.pluginData.run(call);
  // The package receives the source as the session's context names it; a named
  // question rides `request` instead of the resource (plan 6.5). Both branches
  // carry the operation they were resolved with: `question` rewrites the
  // provider to the declared question operation, and a content read without one
  // is refused in `read`.
  const provided=ContextSourceProviders.new(pluginData,read=>run({packageKey:read.provider.packageKey,capability:read.provider.capability!,operation:read.provider.operation!,
    payload:read.question===undefined?{request:decodeJsonValue(ResourceSerde.encode(read.resource))}:{request:read.question},...(read.signal===undefined?{}:{signal:read.signal})}),
    (provider,use)=>app.pluginData.withReadScope({packageKey:provider.packageKey,capability:provider.capability!,operation:provider.operation!},
      scope=>use({db:scope.db,read:question=>scope.read({request:question}),readIn:question=>scope.readIn({request:question}),requireRecovery:()=>scope.requireRecovery()})));
  // A kind two packages both claim stays with Core; neither package is asked against the other.
  if(provided.conflicts.length>0)app.platform.report(`上下文来源有多个提供方，改由工作台读取：${provided.conflicts.join('、')}`);
  // A kind of submission two packages both claim has no provider; neither is asked for its instructions.
  // The same runner asks a provider whether a session of its kind is within its scope.
  const kinds=SessionKindProviders.new(pluginData,run);
  if(kinds.conflicts.length>0)app.platform.report(`提交类型有多个提供方，这些类型没有提供方：${kinds.conflicts.join('、')}`);
  const aiTasks=AiTaskProviders.new(pluginData,run);
  if(aiTasks.conflicts.length>0)app.platform.report(`AI 任务有多个提供方，这些任务没有提供方：${aiTasks.conflicts.join('、')}`);
  const systemDocs=collectSystemDocuments(pluginData);
  if(systemDocs.conflicts.length>0)app.platform.report(`内置文档有多个提供方，这些文档没有提供方：${systemDocs.conflicts.join('、')}`);
  const textResources=TextResourceProviders.new(pluginData,run);
  if(textResources.conflicts.length>0)app.platform.report(`文本资源有多个提供方，这些资源没有提供方：${textResources.conflicts.join('、')}`);
  return {...sources,pluginData,pluginDataSelectionComplete:complete&&identitiesComplete,pluginIdentitySelectionComplete:discoveryComplete&&identitiesComplete,pluginDataSelectionConflicts:[...identityConflicts],modelTransforms,sessionKindInventory:Object.freeze({complete,conflicts:Object.freeze([...kinds.conflicts])}),agentToolSource:pluginToolSource(pluginData,run),...(systemDocs.documents.length===0?{}:{systemDocuments:systemDocs.documents}),...(textResources.providers===null?{}:{textResources:textResources.providers}),...(provided.providers===null?{}:{contextSourceProviders:provided.providers}),...(kinds.providers===null?{}:{sessionKinds:kinds.providers}),...(aiTasks.providers===null?{}:{aiTasks:aiTasks.providers})};
}
async function response(platform:RuntimePluginPlatform,composition:RuntimeComposition,request:Request):Promise<Response>{const origin=localOrigin(request.url);if(origin===null)return errorResponse(403,'runtime_plugin_origin_invalid');if(request.method!=='GET'&&request.method!=='HEAD')return errorResponse(405,'runtime_plugin_method_invalid');const raw=request.url.match(/^[^:]+:\/\/[^/]+(.*)$/u)?.[1]??'',path=(raw.split(/[?#]/u,1)[0]??'')||'/';let asset:CoreAsset;
if(path==='/plugins'||path.startsWith('/plugins/')){if(raw.includes('?'))return errorResponse(400,'runtime_plugin_resource_path_invalid');const route=packageResource(path);if(route===null)return errorResponse(400,'runtime_plugin_resource_path_invalid');try{const resource=await composition.catalog.resource(route[0],route[1]);asset={bytes:resource.bytes,mimeType:resource.mimeType,cspHeader:null};}catch(cause){if(!(cause instanceof RuntimePluginError))throw cause;const error=cause,status=error.httpStatus(),validStatus=status>=100&&status<=599?status:500;let result=errorResponse(validStatus,error.code);try{result=new Response(new Uint8Array(encodeJsonValue(error.toJSON())),{status:validStatus,headers:result.headers});result.headers.set('content-type','application/json');}catch{}return result;}}
else if(path==='/plugin-cache'||path.startsWith('/plugin-cache/')){if(raw.includes('?'))return errorResponse(400,'plugin_cache_resource_path_invalid');const route=pluginCacheResource(path);if(route===null)return errorResponse(400,'plugin_cache_resource_path_invalid');const pluginCache=composition.pluginCache;if(pluginCache===undefined)return errorResponse(503,'plugin_cache_unavailable');try{const entry=await pluginCache.readByHash(route[0],route[1]);if(entry===undefined)return errorResponse(404,'plugin_cache_entry_missing');asset={bytes:entry.bytes,mimeType:entry.type.length>0?entry.type:'application/octet-stream',cspHeader:"default-src 'none'",cacheControl:'public, max-age=31536000, immutable'};}catch(cause){if(cause instanceof RuntimePluginError){const status=cause.httpStatus(),validStatus=status>=100&&status<=599?status:500;let result=errorResponse(validStatus,cause.code);try{result=new Response(new Uint8Array(encodeJsonValue(cause.toJSON())),{status:validStatus,headers:result.headers});result.headers.set('content-type','application/json');}catch{}return result;}if(cause instanceof PluginCacheError){const status=cause.code==='plugin_cache_retired'?403:400;let result=errorResponse(status,cause.code);try{result=new Response(new Uint8Array(encodeJsonValue(cause.toJSON())),{status,headers:result.headers});result.headers.set('content-type','application/json');}catch{}return result;}throw cause;}}
else{const resolved=await platform.resolveAsset(path,request.url.startsWith('https:'));if(resolved===null)return errorResponse(404,'runtime_core_asset_missing');asset=resolved;}
try{const headers=new Headers(platform.configuredHeaders);headers.set('content-type',asset.mimeType);headers.set('access-control-allow-origin',localOrigin(request.headers.get('origin')??'')??origin);headers.set('x-content-type-options','nosniff');if(asset.cspHeader!==null)headers.set('content-security-policy',asset.cspHeader);if(asset.cacheControl!==undefined)headers.set('cache-control',asset.cacheControl);return new Response(request.method==='HEAD'?new Uint8Array():new Uint8Array(asset.bytes),{headers});}catch{return errorResponse(500,'runtime_plugin_response_invalid');}}
function localOrigin(uri:string):string|null{const match=/^([^:]+):\/\/([^/?#]+)(?:[/?#]|$)/u.exec(uri);if(match===null)return null;const scheme=match[1],authority=match[2];if(scheme==='ra-workbench'&&authority==='app')return'ra-workbench://app';if(scheme==='ra-workbench-core'&&authority==='localhost')return'ra-workbench-core://localhost';if(scheme==='http'&&authority==='tauri.localhost')return'http://tauri.localhost';if(scheme==='https'&&authority==='tauri.localhost')return'https://tauri.localhost';return null;}
function packageResource(path:string):readonly[string,string]|null{if(!path.startsWith('/plugins/'))return null;const rest=path.slice(9),slash=rest.indexOf('/');if(slash<0)return null;const key=rest.slice(0,slash),resource=rest.slice(slash+1);if(Buffer.byteLength(key)!==64||!/^[0-9a-f]{64}$/u.test(key)||resource==='')return null;return[key,resource];}
function pluginCacheResource(path:string):readonly[string,string]|null{if(!path.startsWith('/plugin-cache/'))return null;const rest=path.slice(14),slash=rest.indexOf('/');if(slash<0||rest.indexOf('/',slash+1)>=0)return null;const key=rest.slice(0,slash),hash=rest.slice(slash+1);if(Buffer.byteLength(key)!==64||!/^[0-9a-f]{64}$/u.test(key)||Buffer.byteLength(hash)!==64||!/^[0-9a-f]{64}$/u.test(hash))return null;return[key,hash];}
function errorResponse(status:number,code:string){return new Response(Buffer.from(code),{status,headers:{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});}
