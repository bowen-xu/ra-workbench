import {retainService} from './sql-fixture.mts';
import {after} from 'node:test';
import {RetrievalSelection} from '../../../../src/agent/retrieval-context.mts';
/** Full original tests/native_trace/fixture.rs; synthetic host protocol and static SQL only. */
import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {mkdir,writeFile,copyFile,readFile,access} from 'node:fs/promises';import {join} from 'node:path';import {setTimeout as sleep} from 'node:timers/promises';import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';import {type NoteTraceBinding} from '../../../../src/runtime-plugins/literature-trace/binding.mts';import {TempDir,request,withDb,scalar,must,type Fixture} from './fixture.mts';import {timeout} from './runner-fixture.mts';
export {timeout};export const TRACE='native-note-trace',QUERY='Synthetic native retrieval query',BODY='[CN-S1] Unchanged native retrieval evidence\0original bytes',WAIT=8000;
export async function attach(f:Fixture,executable:Uint8Array){const directory=await TempDir.new(),package_=join(directory.path,'literature');await mkdir(join(package_,'data'),{recursive:true});await writeFile(join(package_,'host'),executable);for(const part of ['read','expire','mark-sent']){const name=`trace-${part}.v1.sql`;await copyFile(new URL('./native-resources/'+name,import.meta.url),join(package_,'data',name));}await writeFile(join(package_,'manifest.json'),encodeJsonValue({formatVersion:2n,id:'literature_library',version:'0.1.0',apiVersion:1n,dependencies:{required:[],optional:[]},consumes:{required:[],optional:[]},provides:[{id:'literature.note-trace-decision',version:1n}],native:{protocolVersion:2n,os:process.platform==='darwin'?'macos':process.platform,arch:process.arch==='arm64'?'aarch64':process.arch==='x64'?'x86_64':process.arch,entry:'host'}}));const catalog=new RuntimePluginCatalog(directory.path),key=must((await catalog.discover()).packages[0]).packageKey,service=new LiteratureTraceService(catalog);retainService(f.root,async()=>{await service.shutdown();await directory[Symbol.asyncDispose]();});f.store=f.store.withNativeNoteTrace({service,packageKey:key});after(async()=>{await service.shutdown();await directory[Symbol.asyncDispose]();});return{directory,service,key};}
export async function realHost(){const path=process.env.RESEARCH_ASSISTANT_TEST_LITERATURE_HOST;assert.ok(path,'set RESEARCH_ASSISTANT_TEST_LITERATURE_HOST to the independently built literature host');return readFile(path);}
export function trace(f:Fixture){return withDb(f,db=>db.run("insert into concept_retrieval_traces\n         (id,paper_id,query_sha256,status,config_json,context_text,context_sha256,\n          seed_count,edge_count,source_count,external_paper_count,created_at,expires_at)\n         values(?1,null,?2,'previewed','{}',?3,?4,0,0,0,0,'now','2999-01-01T00:00:00.000Z')",[TRACE,createHash('sha256').update(QUERY).digest('hex'),BODY,createHash('sha256').update(BODY).digest('hex')]));}
export function input(f:Fixture,id:string){return{...request(f,id),retrieval:new RetrievalSelection(TRACE,QUERY)};}
export function status(f:Fixture){return withDb(f,db=>scalar(db,'select status from concept_retrieval_traces where id=?1',[TRACE]));}
const HANDSHAKE=String.raw`IFS= read -r line
identity=${'${line%\\"body\\":*}'}
printf '%s"body":{"kind":"initialized","capability":"literature.note-trace-decision","version":1}}\n' "$identity"
IFS= read -r line
identity=${'${line%\\"body\\":*}'}
`;
const READY=String.raw`printf '%s"body":{"kind":"noteTraceDecision","decision":{"status":"ready","markSent":{"expectedRows":1,"onMismatch":"already_consumed"}}}}\n' "$identity"
IFS= read -r line
identity=${'${line%\\"body\\":*}'}
printf '%s"body":{"kind":"shutdownComplete"}}\n' "$identity"
`;
export function pausedHost(marker:string,gate:string|null){const wait=gate===null?'IFS= read -r cancelled\n':`while [ ! -f '${gate}' ]; do sleep 0.01; done\n${READY}`;return Buffer.from(`#!/bin/sh\n${HANDSHAKE}touch '${marker}'\n${wait}`);}
export function waitForMarker(marker:string){return timeout(WAIT,(async()=>{for(;;){try{await access(marker);return;}catch{await sleep(10);}}})());}
