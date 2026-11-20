import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original context_metadata_fixture.rs fresh business fixture preparation.
import fs from 'node:fs/promises';
import {join,dirname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodeJsonValue,encodePrettyJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CAPABILITY_ID,CAPABILITY_VERSION} from '@research-assistant/workbench-backend-sdk/context-metadata';
import {RuntimePluginCatalog} from '../../runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {AppStore,AppStorePorts} from '../../storage/index.mts';
import {RuntimeEvents} from '../../runtime-events.mts';
import {requireDevelopmentBuild} from '../development-build.mts';
import {sources} from '../core-sources.mts';
import {prepare} from './context-metadata-fixture/seed.mts';
const FLAG='--context-metadata-fixture',PREFIX='l09-context-group-fixture-';
export interface Request {packageRoot:string;packageKey:string}
export function argument(args:readonly string[]):Request|null{
  if(args.length===3&&args[1]===FLAG&&validKey(args[2]!))return{packageRoot:args[0]!,packageKey:args[2]!};
  if(args.some(value=>value.startsWith(FLAG)))throw new Error('usage: literature-catalog-check <controlled-package-root> --context-metadata-fixture <exact-package-key>; fresh preparation only');
  return null;
}
function validKey(key:string):boolean{return Buffer.byteLength(key)===64&&/^[0-9a-f]+$/.test(key);}
export async function run(request:Request,repositoryRoot=fileURLToPath(new URL('../../../../../',import.meta.url)),print=(text:string)=>process.stdout.write(text+'\n')):Promise<void>{
  try{requireDevelopmentBuild();}catch{throw new Error('context metadata fixture requires debug --no-default-features --features development-data');}
  const root=await fs.realpath(repositoryRoot),temporary=join(root,'.tmp');
  if(!(await fs.lstat(temporary)).isDirectory()||dirname(await fs.realpath(temporary))!==root)throw new Error('context metadata fixture requires the real repository .tmp directory');
  if(!(await fs.lstat(request.packageRoot)).isDirectory())throw new Error('context metadata fixture package root must be a real directory');
  const packageRoot=await fs.realpath(request.packageRoot),tail=relative(temporary,packageRoot);
  if(!tail||tail==='..'||tail.startsWith('../')||isAbsolute(tail))throw new Error('context metadata fixture accepts an explicit package root below repository .tmp');
  const catalog=new RuntimePluginCatalog(packageRoot),listing=await catalog.discover();
  if(listing.packages.length!==1||listing.packages[0]!.packageKey!==request.packageKey||!isJsonObject(listing.packages[0]!.manifest)||listing.packages[0]!.manifest.id!=='literature_library')throw new Error('context metadata fixture requires exactly the selected literature package');
  const provides=listing.packages[0]!.manifest.provides;
  if(!Array.isArray(provides)||!provides.some(value=>isJsonObject(value)&&value.id===CAPABILITY_ID&&value.version===BigInt(CAPABILITY_VERSION)))throw new Error('selected fixture package does not declare context metadata projection');
  const parent=join(temporary,'runtime-plugins');try{await fs.stat(parent);}catch{await fs.mkdir(parent);}
  if(!(await fs.lstat(parent)).isDirectory()||dirname(await fs.realpath(parent))!==temporary)throw new Error('context metadata fixture parent escaped repository temporary ownership');
  const directory=await fs.realpath(await fs.mkdtemp(join(parent,PREFIX)));if(dirname(directory)!==parent)throw new Error('fresh context metadata fixture escaped its fixed parent');
  const storePath=join(directory,'store'),configuration=join(directory,'configuration');await fs.mkdir(configuration);
  const service=new LiteratureTraceService(catalog),key=request.packageKey;
  let store=await AppStore.openWithPaths({dataDirectory:storePath,agentConfigurationDirectory:configuration},AppStorePorts.withEvents(new RuntimeEvents(()=>undefined),sources()));
  store=store.withNativeNoteTrace({service,packageKey:key});
  if(dirname(await fs.realpath(storePath))!==directory||dirname(await fs.realpath(configuration))!==directory)throw new Error('fresh fixture Store/configuration identity differs');
  let result:{ok:true;receipt:Record<string,JsonValue>}|{ok:false;error:unknown};
  let prepared:{ok:true;value:Record<string,JsonValue>}|{ok:false;error:unknown};try{prepared={ok:true,value:await prepare(store,service,key)};}catch(error){prepared={ok:false,error};}
  let closed:{ok:true}|{ok:false;error:unknown};try{await service.shutdown();closed={ok:true};}catch(error){closed={ok:false,error};}
  if(!prepared.ok)result={ok:false,error:closed.ok?prepared.error:new Error(`context fixture preparation failed: ${String(prepared.error)}; Native shutdown failed: ${String(closed.error)}`)};else if(!closed.ok)result={ok:false,error:closed.error};else result={ok:true,receipt:prepared.value};
  const database=store.sharedAgentConnection();store[Symbol.dispose]();
  const released=service.strongCount()===1;service[Symbol.dispose]();
  await database.shutdown();database[Symbol.dispose]();
  if(!released)throw new Error('context metadata fixture retained an operation owner');
  if(!result.ok)throw result.error;const receipt=result.receipt;
  Object.assign(receipt,{kind:'context-metadata-gui-business-fixture',version:1n,status:'prepared-business-fixture-only',packageKey:key,packageRoot,store:storePath,configuration,shutdown:{native:'passed',database:'passed',ownersReleased:true},scope:'Fresh seeded business fixture through original catalog and Core Note/structured writers. No Agent admission, model history, tool proof, parser/PDF, GUI, failure recovery or cold acceptance. This mode accepts no existing Store and has no reopen/reseed branch.'});
  const path=join(directory,'fixture.json'),output=await fs.open(path,'wx');try{const bytes=Buffer.concat([Buffer.from(encodePrettyJsonValue(receipt)),Buffer.from('\n')]);let offset=0;while(offset<bytes.length){const written=(await output.write(bytes,offset,bytes.length-offset,null)).bytesWritten;if(!written)throw new Error('failed to write whole buffer');offset+=written;}await output.sync();}finally{await output.close();}
  print(Buffer.from(encodeJsonValue({receipt:path,status:receipt.status!,store:storePath,run:directory})).toString('utf8'));
}
