// Original app/runtime_plugins/startup_tests.rs Fixture/unexpected_purge helpers, c54f796.
import fs from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';
import {testRepositoryRoot} from '../../../src/runtime/test-repository.mts';
import {RuntimePluginCatalog} from '../../../src/runtime-plugins/index.mts';
import {CAPABILITY_ID,CAPABILITY_VERSION} from '@research-assistant/workbench-backend-sdk/trash-cleanup';
import {decodeJsonValue,encodeJsonValue,isJsonObject,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NativeProfile} from '../../../src/runtime-plugins/native/profile.mts';
export {fs,path,RuntimePluginCatalog};
export async function unexpectedPurge(_:string):Promise<void>{throw new Error('Unselected or rejected startup providers must not invoke purge');}
export class Fixture implements AsyncDisposable{
 private constructor(readonly root:string,readonly catalog:RuntimePluginCatalog){}
 static async new(){const root=await fs.mkdtemp(path.join(tmpdir(),'startup-')),directory=path.join(root,'literature');await fs.mkdir(path.join(directory,'data'),{recursive:true});await fs.writeFile(path.join(directory,'host'),'synthetic startup host; never executed');await fs.writeFile(path.join(directory,'manifest.json'),encodeJsonValue({formatVersion:2n,id:'source_fixture',version:'0.1.0',apiVersion:1n,dependencies:{required:[],optional:[]},consumes:{required:[],optional:[]},provides:[{id:'literature.note-trace-decision',version:1n},{id:CAPABILITY_ID,version:BigInt(CAPABILITY_VERSION)}],native:{role:NativeProfile.SourceTrace,protocolVersion:2n,os:process.platform==='darwin'?'macos':process.platform,arch:process.arch==='arm64'?'aarch64':process.arch==='x64'?'x86_64':process.arch,entry:'host'}}));return new Fixture(root,new RuntimePluginCatalog(root));}
 async manifest(change:(value:Record<string,JsonValue>)=>void){const filename=path.join(this.root,'literature/manifest.json'),value=decodeJsonValue(await fs.readFile(filename));if(!isJsonObject(value))throw new Error('expected fixture manifest');change(value);await fs.writeFile(filename,encodeJsonValue(value));}
 async key(){const listing=await this.catalog.discover();if(listing.packages[0]===undefined)throw new Error('expected fixture package');return listing.packages[0].packageKey;}
 async copyResources(){const source=path.join(testRepositoryRoot(),'tests/fixtures/native-resources-v1/literature/');for(const entry of await fs.readdir(source,{withFileTypes:true}))if(path.extname(entry.name)==='.sql')await fs.copyFile(path.join(source,entry.name),path.join(this.root,'literature/data',entry.name));}
 async [Symbol.asyncDispose](){await fs.rm(this.root,{recursive:true,force:true});}
}
export async function bounded<Value>(pending:Promise<Value>):Promise<Value>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([pending,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('original startup test timeout')),8_000);})]);}finally{if(timer!==undefined)clearTimeout(timer);}}
