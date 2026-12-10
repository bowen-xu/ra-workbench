import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
/** Original native/package/tests.rs fixtures. */
import assert from'node:assert/strict';import type{TestContext}from'node:test';import fs from'node:fs/promises';import path from'node:path';
import{encodeJsonValue,decodeJsonValue,type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{CAPABILITY_ID as PROJECT_FILES}from'@research-assistant/workbench-backend-sdk/project-files-protocol';import{CAPABILITY_ID as IMPORT_PREVIEW}from'@research-assistant/workbench-backend-sdk/protocol';
import{RuntimePluginCatalog}from'../../../../src/runtime-plugins/index.mts';import{NativeHostError}from'../../../../src/runtime-plugins/native/diagnostics.mts';
const TEMP_ROOT=path.join(testRepositoryRoot(), '.tmp/stages-3/original-native');
export class TempDir implements AsyncDisposable{
 private closed=false;private constructor(readonly path:string){}
 static async create(t?:TestContext):Promise<TempDir>{await fs.mkdir(TEMP_ROOT,{recursive:true});const value=new TempDir(await fs.mkdtemp(path.join(TEMP_ROOT,'case-')));t?.after(()=>value[Symbol.asyncDispose]());return value;}
 async[Symbol.asyncDispose]():Promise<void>{if(!this.closed){this.closed=true;await fs.rm(this.path,{recursive:true,force:true});}}
}
export const os=process.platform==='darwin'?'macos':process.platform,arch=process.arch==='arm64'?'aarch64':process.arch==='x64'?'x86_64':process.arch;
export function object(value:JsonValue|undefined):Record<string,JsonValue>{assert.ok(isJsonObject(value));return value;}
export function array(value:JsonValue|undefined):JsonValue[]{assert.ok(Array.isArray(value));return value;}
export async function fixture(t:TestContext,bytes:Uint8Array){const root=await TempDir.create(t),packagePath=path.join(root.path,'writing');await fs.mkdir(packagePath);await fs.writeFile(path.join(packagePath,'host'),bytes);await fs.writeFile(path.join(packagePath,'manifest.json'),encodeJsonValue({formatVersion:2n,id:'project_fixture',version:'1.0.0',apiVersion:1n,dependencies:{required:[],optional:[]},consumes:{required:[],optional:[]},provides:[{id:'writing.import-preview',version:1n}],native:{role:'preview',protocolVersion:1n,os,arch,entry:'host'}}));const catalog=new RuntimePluginCatalog(root.path).withNativeWritingPreview(true);t.after(()=>catalog[Symbol.asyncDispose]());const key=await discoverKey(catalog);return{root,catalog,key};}
export async function projectFixture(t:TestContext,bytes:Uint8Array){const{root,catalog}=await fixture(t,bytes),directory=path.join(root.path,'writing');await fs.writeFile(path.join(directory,'manifest.json'),encodeJsonValue({formatVersion:2n,id:'project_fixture',version:'1.0.0',apiVersion:1n,dependencies:{required:[],optional:[]},consumes:{required:[],optional:[]},provides:[{id:PROJECT_FILES,version:1n},{id:IMPORT_PREVIEW,version:1n}],native:{role:'project',protocolVersion:2n,os,arch,entry:'host'}}));const key=await discoverKey(catalog);return{root,catalog,key};}
export async function readManifest(file:string):Promise<Record<string,JsonValue>>{return object(decodeJsonValue(await fs.readFile(file)));}
export function writeManifest(file:string,value:JsonValue):Promise<void>{return fs.writeFile(file,encodeJsonValue(value));}
export async function writeCombinedFiles(root:TempDir):Promise<void>{await fs.writeFile(path.join(root.path,'writing/entry.js'),'export {};');await fs.writeFile(path.join(root.path,'writing/style.css'),'/* synthetic */');}
export async function discoverKey(catalog:RuntimePluginCatalog):Promise<string>{const first=(await catalog.discover()).packages[0];assert.ok(first);return first.packageKey;}
export async function failure(action:()=>Promise<unknown>):Promise<NativeHostError>{try{await action();}catch(cause){assert.ok(cause instanceof NativeHostError);return cause;}assert.fail('original operation unexpectedly succeeded');}
export async function exists(file:string):Promise<boolean>{try{await fs.stat(file);return true;}catch{return false;}}
