import {Binding as WritingContextBinding} from '../runtime-plugins/project-files/context.mts';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original controlled catalog, explicit binding and local-origin protocol composition.
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import type {Protocol} from 'electron';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog,RuntimePluginError,type RuntimePluginPackage} from '../runtime-plugins/index.mts';
import {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import {PluginDataService} from '../plugin-data/service.mts';
import {modelTransformSource} from '../plugin-data/model-transforms.mts';
import {pluginToolSource, type PluginToolRunner} from '../agent/plugin-tools.mts';
import {ContextSourceProviders} from '../agent/context-session/source-providers.mts';
import {SessionKindProviders} from '../agent/session-kinds.mts';
import {AiTaskProviders} from '../ai/task-providers.mts';
import {ResourceSerde} from '../agent/context-session/sources/contracts.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {declaresPluginData} from '../plugin-data/declaration.mts';
import {NativePreviewService,NativeHostError,NativeProfile} from '../runtime-plugins/native/index.mts';
import {acceptTrashCleanup} from '../runtime-plugins/native/package.mts';
import {OwnedTask} from '../runtime-plugins/native/owned-task.mts';
import type {AppStore,AppStoreSources} from '../storage/index.mts';
import {developmentDataDirectoryOverride} from '../storage/environment.mts';
import {DEVELOPMENT_DATA} from './development-build.mts';
export const DIRECTORY_VARIABLE='RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY';
export interface CoreAsset{bytes:Uint8Array;mimeType:string;cspHeader:string|null}
export interface RuntimePluginPlatform{protocol:Pick<Protocol,'handle'>;resourceDirectory():Promise<string>;appDataDirectory():Promise<string>;resolveAsset(path:string,https:boolean):Promise<CoreAsset|null>;configuredHeaders:HeadersInit|undefined;report(message:string):void}
export interface RuntimeComposition{platform:RuntimePluginPlatform;catalog:RuntimePluginCatalog;nativePreview:NativePreviewService;literatureTrace:LiteratureTraceService;pluginData:PluginDataService}
export function configure(platform:RuntimePluginPlatform):RuntimeComposition{const catalog=new RuntimePluginCatalog(process.env[DIRECTORY_VARIABLE]??null).withNativeWritingPreview(process.env.RESEARCH_ASSISTANT_NATIVE_WRITING_PREVIEW==='1'),nativePreview=new NativePreviewService(catalog),literatureTrace=new LiteratureTraceService(catalog),pluginData=new PluginDataService(catalog,{backendEnvironment:async(pluginId,store)=>({'RESEARCH_ASSISTANT_PLUGIN_DATA':join(store.pluginWorkspacesDirectory(),pluginId)})}),composition={platform,catalog,nativePreview,literatureTrace,pluginData};platform.protocol.handle('ra-workbench-core',request=>response(platform,catalog,request));return composition;}
export async function attachBundledPackages(app:RuntimeComposition){if(process.env[DIRECTORY_VARIABLE]===undefined){const directory=join(await app.platform.resourceDirectory(),'plugins');let exists=false;try{await access(directory);exists=true;}catch(cause){if(!(cause instanceof Error&&'code'in cause&&cause.code==='ENOENT'))app.catalog.markSelectionIncomplete();}if(exists)app.catalog.attachBundledRoot(directory);}const dataDirectory=DEVELOPMENT_DATA?developmentDataDirectoryOverride()??await app.platform.appDataDirectory():await app.platform.appDataDirectory();await app.catalog.attachManagedRoot(join(dataDirectory,'plugins'));}
export async function attachNoteTrace(app:RuntimeComposition,sources:AppStoreSources):Promise<AppStoreSources>{const packageKey=await bindingPackageKey(app,'RESEARCH_ASSISTANT_NATIVE_NOTE_TRACE_PACKAGE_KEY',NativeProfile.SourceTrace);if(packageKey===null)return sources;return{...sources,nativeNoteTrace:{service:app.literatureTrace,packageKey}};}
/** Data of the packages selected for this run. A package whose declaration is
 * invalid is reported and left without data; Core still starts. */
export async function attachPluginData(app:Pick<RuntimeComposition,'platform'|'catalog'|'pluginData'>,sources:AppStoreSources):Promise<AppStoreSources>{
  let packages:readonly RuntimePluginPackage[], complete:boolean;
  try{const selected=await app.catalog.discoverSelection();packages=selected.listing.packages;complete=selected.complete;}catch(cause){app.platform.report(`插件数据未准备：${String(cause)}`);return {...sources,pluginDataSelectionComplete:false,pluginDataSelectionConflicts:[],modelTransforms:modelTransformSource([],false,request=>app.pluginData.runModelTransform(request)),sessionKindInventory:Object.freeze({complete:false,conflicts:Object.freeze([])})};}
  const identities=new Set<string>(),identityConflicts=new Set<string>();let identitiesComplete=true;
  for(const package_ of packages){const id=isJsonObject(package_.manifest)?package_.manifest.id:undefined;
    if(typeof id!=='string'||!/^[a-z][a-z0-9_-]*$/u.test(id)){identitiesComplete=false;continue;}
    if(identities.has(id))identityConflicts.add(id);else identities.add(id);}
  const pluginData=[];
  for(const package_ of packages){if(!declaresPluginData(package_)){if(isJsonObject(package_.manifest)&&package_.manifest.agent!==undefined)complete=false;continue;}
    try{const data=await app.pluginData.declaration(package_.packageKey);if(data!==undefined)pluginData.push(data);else complete=false;}
    catch(cause){complete=false;app.platform.report(`插件数据声明无效 [${package_.packageKey}]：${cause instanceof Error?cause.message:String(cause)}`);}}
  // The same packages' Agent tools and context sources reach sessions through the store.
  const modelTransforms=modelTransformSource(pluginData,complete,request=>app.pluginData.runModelTransform(request));
  // Preserve existing source behavior, but never attest an inherited list as
  // the result of this discovery when no package data was discovered here.
  if(pluginData.length===0)return {...sources,pluginDataSelectionComplete:complete&&identitiesComplete&&(sources.pluginData?.length??0)===0,pluginDataSelectionConflicts:[...identityConflicts],modelTransforms,sessionKindInventory:Object.freeze({complete,conflicts:Object.freeze([])})};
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
  return {...sources,pluginData,pluginDataSelectionComplete:complete&&identitiesComplete,pluginDataSelectionConflicts:[...identityConflicts],modelTransforms,sessionKindInventory:Object.freeze({complete,conflicts:Object.freeze([...kinds.conflicts])}),agentToolSource:pluginToolSource(pluginData,run),...(provided.providers===null?{}:{contextSourceProviders:provided.providers}),...(kinds.providers===null?{}:{sessionKinds:kinds.providers}),...(aiTasks.providers===null?{}:{aiTasks:aiTasks.providers})};
}
export async function attachWritingContext(app:RuntimeComposition,store:AppStore){const packageKey=await bindingPackageKey(app,'RESEARCH_ASSISTANT_NATIVE_WRITING_PACKAGE_KEY',NativeProfile.ProjectFiles);if(packageKey===null)return store;return store.withNativeWritingContext(new WritingContextBinding(app.nativePreview,app.catalog,packageKey));}
async function bindingPackageKey(app:RuntimeComposition,variable:string,profile:NativeProfile):Promise<string|null>{const override=process.env[variable];if(override!==undefined)return Buffer.byteLength(override)===64&&/^[0-9a-f]{64}$/u.test(override)?override:'';try{let listing;try{listing=await app.catalog.discover();}catch(cause){if(!(cause instanceof RuntimePluginError))throw cause;const error=cause,diagnostic=NativeHostError.forProfile(profile,error.code,error.message);throw error.packageKey===null?diagnostic:diagnostic.package(error.packageKey);}return selectNativePackage(listing.packages,profile);}catch(cause){if(!(cause instanceof NativeHostError))throw cause;app.platform.report(`原生插件绑定不可用 [${cause.code}]：${cause.message}`);return null;}}
export type StartupTrashCleanup={kind:'NoProvider'}|{kind:'Completed';packageKey:string};
export async function purgeExpiredTrashOnStartup(app:RuntimeComposition,store:AppStore){const database=store.sharedAgentConnection();return runStartupPurge(app.catalog,async packageKey=>{const warnings=await app.literatureTrace.purgeExpiredTrash(database,packageKey);for(const warning of warnings)app.platform.report(`回收站到期清理警告：${warning}`);});}
export function startupCatalogError(error:unknown){if(!(error instanceof RuntimePluginError))throw error;const diagnostic=NativeHostError.forProfile(NativeProfile.SourceTrace,error.code,error.message);return error.packageKey===null?diagnostic:diagnostic.package(error.packageKey);}
export function selectStartupPackage(packages:readonly RuntimePluginPackage[]){return selectNativePackage(packages,NativeProfile.SourceTrace);}
export function selectNativePackage(packages:readonly RuntimePluginPackage[],profile:NativeProfile):string|null{
  const capability = NativeProfile.capability(profile);
  const providers = packages.filter(package_ => {
    if (!isJsonObject(package_.manifest)) return false;
    const native = isJsonObject(package_.manifest.native) ? package_.manifest.native : undefined;
    if (native !== undefined && native.role !== undefined && native.role !== null && native.role !== profile) return false;
    if (native !== undefined && native.role === profile) return true;
    return Array.isArray(package_.manifest.provides)
      && package_.manifest.provides.some(value => isJsonObject(value) && value.id === capability
        && (value.version === 1n || value.version === 1));
  });
  if(providers.length===0)return null;
  if(providers.length===1)return providers[0]!.packageKey;
  throw NativeHostError.forProfile(profile,'plugin_host_package_ambiguous','受控目录存在同一能力的多个包，未选择提供者。');
}
export async function runStartupPurge(catalog:RuntimePluginCatalog,purge:(key:string)=>Promise<void>):Promise<StartupTrashCleanup>{const task=new OwnedTask(async()=>{try{let listing;try{listing=await catalog.discover();}catch(cause){throw startupCatalogError(cause);}const packageKey=selectStartupPackage(listing.packages);if(packageKey===null)return{Ok:null} as const;await acceptTrashCleanup(catalog,packageKey);return{Ok:packageKey} as const;}catch(cause){if(cause instanceof NativeHostError)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch{throw NativeHostError.forProfile(NativeProfile.SourceTrace,'plugin_host_accept_failed','启动清理的插件包核对任务未完成。');}if('Err'in result)throw result.Err;if(result.Ok===null)return{kind:'NoProvider'};await purge(result.Ok);return{kind:'Completed',packageKey:result.Ok};}
async function response(platform:RuntimePluginPlatform,catalog:RuntimePluginCatalog,request:Request):Promise<Response>{const origin=localOrigin(request.url);if(origin===null)return errorResponse(403,'runtime_plugin_origin_invalid');if(request.method!=='GET'&&request.method!=='HEAD')return errorResponse(405,'runtime_plugin_method_invalid');const raw=request.url.match(/^[^:]+:\/\/[^/]+(.*)$/u)?.[1]??'',path=(raw.split(/[?#]/u,1)[0]??'')||'/';let asset:CoreAsset;
if(path==='/plugins'||path.startsWith('/plugins/')){if(raw.includes('?'))return errorResponse(400,'runtime_plugin_resource_path_invalid');const route=packageResource(path);if(route===null)return errorResponse(400,'runtime_plugin_resource_path_invalid');try{const resource=await catalog.resource(route[0],route[1]);asset={bytes:resource.bytes,mimeType:resource.mimeType,cspHeader:null};}catch(cause){if(!(cause instanceof RuntimePluginError))throw cause;const error=cause,status=error.httpStatus(),validStatus=status>=100&&status<=599?status:500;let result=errorResponse(validStatus,error.code);try{result=new Response(new Uint8Array(encodeJsonValue(error.toJSON())),{status:validStatus,headers:result.headers});result.headers.set('content-type','application/json');}catch{}return result;}}
else{const resolved=await platform.resolveAsset(path,request.url.startsWith('https:'));if(resolved===null)return errorResponse(404,'runtime_core_asset_missing');asset=resolved;}
try{const headers=new Headers(platform.configuredHeaders);headers.set('content-type',asset.mimeType);headers.set('access-control-allow-origin',localOrigin(request.headers.get('origin')??'')??origin);headers.set('x-content-type-options','nosniff');if(asset.cspHeader!==null)headers.set('content-security-policy',asset.cspHeader);return new Response(request.method==='HEAD'?new Uint8Array():new Uint8Array(asset.bytes),{headers});}catch{return errorResponse(500,'runtime_plugin_response_invalid');}}
function localOrigin(uri:string):string|null{const match=/^([^:]+):\/\/([^/?#]+)(?:[/?#]|$)/u.exec(uri);if(match===null)return null;const scheme=match[1],authority=match[2];if(scheme==='ra-workbench'&&authority==='app')return'ra-workbench://app';if(scheme==='ra-workbench-core'&&authority==='localhost')return'ra-workbench-core://localhost';if(scheme==='http'&&authority==='tauri.localhost')return'http://tauri.localhost';if(scheme==='https'&&authority==='tauri.localhost')return'https://tauri.localhost';return null;}
function packageResource(path:string):readonly[string,string]|null{if(!path.startsWith('/plugins/'))return null;const rest=path.slice(9),slash=rest.indexOf('/');if(slash<0)return null;const key=rest.slice(0,slash),resource=rest.slice(slash+1);if(Buffer.byteLength(key)!==64||!/^[0-9a-f]{64}$/u.test(key)||resource==='')return null;return[key,resource];}
function errorResponse(status:number,code:string){return new Response(Buffer.from(code),{status,headers:{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});}
