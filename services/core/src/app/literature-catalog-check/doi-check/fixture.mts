import {NoteDocumentSerde} from '@research-assistant/workbench-backend-sdk/note-document';
import {withFirstBlockContent} from '../note-fixture.mts';
// Complete original doi_check/fixture.rs, Workbench c54f796. No fixture is started on import.
import {createServer, type Socket} from 'node:net';
import {once} from 'node:events';
import type {AppStore} from '../../../storage/index.mts';
import type {SharedDatabase} from '../../../data-interface/index.mts';
import type {Connection} from '../../../storage/connection.mts';
import type {LiteratureTraceService} from '../../../runtime-plugins/literature-trace/service.mts';
import {previewDoiFixture} from '../../../runtime-plugins/literature-trace/service/doi.mts';
import {NativeHostError} from '../../../runtime-plugins/native/diagnostics.mts';
import {DEBUG_ASSERTIONS} from '../../development-build.mts';
import * as notes from '../../../notes/index.mts';
import {deferredTransaction} from '../../../notes/transaction.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {jsonString, readInteger, requiredRow} from '../../../notes/sql-values.mts';
export const NOTE='doi-cli-independent-note',DOI='10.1000/doi-fixture',RAW='https://doi.org/10.1000/DOI-FIXTURE.',BODY='Independent synthetic Core Note before DOI HTTP',SAVED_BODY='Independent synthetic Core Note saved while DOI HTTP waits';
export async function seed(store:AppStore){const db=await store.connection();try{await deferredTransaction(db.raw,async tx=>{await notes.createPageWithPaperIn(tx,{title:'Synthetic DOI Core Note',parentPageId:null,parentBlockPosition:null},null,NOTE);await writeNote(tx,BODY);});}finally{await db.close();}return note(store);}
async function writeNote(tx:Connection,body:string){const revision=readInteger(await requiredRow(tx,'select revision from note_pages where id=?1',[NOTE]),'revision'),document=withFirstBlockContent(await notes.loadDocumentValue(tx,NOTE),{kind:'inline',items:[{type:'text',text:body,styles:[]}]});await notes.saveDocumentIn(tx,{document,expectedRevision:revision,saveReason:'manual'});}
export async function saveDuringHttp(database:SharedDatabase){const db=await database.lock();try{await deferredTransaction(db.raw,tx=>writeNote(tx,SAVED_BODY));return decodeJsonValue(NoteDocumentSerde.encode(await notes.loadDocumentValue(db.raw,NOTE)));}finally{await db.close();}}
export async function note(store:AppStore){const db=await store.connection();try{return decodeJsonValue(NoteDocumentSerde.encode(await notes.loadDocumentValue(db.raw,NOTE)));}finally{await db.close();}}
export function response(title:string,volume:string):string{return jsonString({type:'journal-article',title,volume,issued:{'date-parts':[[2026n]]},author:[{family:'Synthetic',given:'Researcher'}],keyword:'alpha;beta'});}
export function preview(service:LiteratureTraceService,database:SharedDatabase,key:string,doi:string,itemId:string|null,resolver:URL){if(DEBUG_ASSERTIONS)return previewDoiFixture(service,database,key,doi,itemId,resolver);throw NativeHostError.forProfile('noteTraceDecision','plugin_host_profile_unsupported','DOI CLI loopback fixture requires a debug build.');}
export interface Http {url:URL;seen:Promise<void>;release:{send():void};task:Promise<string>;abort():void}
/** Original one-response TCP closure, 8192-byte header and 60-second deadline. */
export async function http(status:string,body:string):Promise<Http>{
  const accepted=Promise.withResolvers<Socket>(),seen=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let socket:Socket|undefined;
  const server=createServer(value=>{socket=value;value.pause();accepted.resolve(value);});server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();if(address===null||typeof address==='string')throw new Error('missing loopback fixture address');
  const url=new URL(`http://127.0.0.1:${address.port}/doi-fixture`),response=Buffer.from(`HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  const timeout=Promise.withResolvers<never>();const timer=setTimeout(()=>{const error=new Error('synthetic HTTP fixture timed out');server.close();socket?.destroy(error);timeout.reject(error);},60_000);
  const operation=(async()=>{const stream=await accepted.promise,request:number[]=[];while(!(request.length>=4&&request.slice(-4).every((v,i)=>v===[13,10,13,10][i]))){if(request.length>=8192)throw new Error('synthetic HTTP header exceeded bound');const byte=stream.read(1);if(byte===null){if(stream.readableEnded)throw new Error('unexpected end of synthetic HTTP request');await once(stream,'readable');continue;}request.push(byte[0]);}seen.resolve();await release.promise;await new Promise<void>((resolve,reject)=>stream.end(response,(error?:Error|null)=>error?reject(error):resolve()));return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(request));})();
  const task=Promise.race([operation,timeout.promise]).catch(error=>{seen.reject(error);throw error;}).finally(()=>{clearTimeout(timer);server.close();});
  return{url,seen:seen.promise,release:{send:()=>release.resolve()},task,abort:()=>{const error=new Error('synthetic response not released');release.reject(error);accepted.reject(error);socket?.destroy();server.close();}};
}
export function checkRequest(request:string):void{const headers=request.replace(/[A-Z]/g,c=>c.toLowerCase());if(!request.startsWith('GET /doi-fixture HTTP/1.1\r\n')||!headers.includes('accept: application/vnd.datacite.datacite+json, application/vnd.crossref.unixref+xml, application/vnd.citationstyles.csl+json\r\n')||!headers.includes('user-agent: researchassistant/0.1 (local desktop research tool)\r\n'))throw new Error('DOI fixture did not receive the original resolver GET/Accept/UA');}
