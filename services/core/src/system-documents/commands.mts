// Original system_documents/commands.rs. Human IPC is separate from model tool registration.
import {isAbsolute,join} from 'node:path';
import {realpath,stat} from 'node:fs/promises';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../storage/index.mts';
import {writeNewFile} from '../export-file.mts';
import * as storage from './storage.mts';
import * as registry from './registry.mts';
export interface Write{id:string;expectedRevision:string;content:string;baseline:string}
export const WriteSerde=defineSerde<Write>({kind:'struct',denyUnknown:true,fields:Object.fromEntries(['id','expectedRevision','content','baseline'].map(key=>[key,{shape:{kind:'string'}}]))});
export function systemDocumentsList(store:AppStore){return storage.list(store.agentConfigurationDirectory(),store.systemDocuments());}
export function systemDocumentsRead(store:AppStore,id:string){return storage.read(store.agentConfigurationDirectory(),id,store.systemDocuments());}
export function systemDocumentsWrite(store:AppStore,input:Write){return storage.write(store.agentConfigurationDirectory(),input.id,input.expectedRevision,input.content,input.baseline,store.systemDocuments());}
export function systemDocumentsPending(store:AppStore,conversationId:string){return store.systemDocumentApprovals().pending(conversationId);}
export function systemDocumentsDecide(store:AppStore,conversationId:string,requestId:string,allow:boolean){return store.systemDocumentApprovals().decide(conversationId,requestId,allow);}
export async function systemDocumentsLocation(store:AppStore,id:string){registry.definition(id,store.systemDocuments());let root:string;try{root=await realpath(store.agentConfigurationDirectory());}catch{throw new Error('找不到本地文档存储');}const backing=join(root,'builtin-documents.v1.json');try{if((await stat(backing)).isFile())return backing;}catch{}return root;}
export async function textDocumentExport(destination:string,content:string){if(!isAbsolute(destination)||Buffer.byteLength(content)>16*1024*1024)throw new Error('另存为路径或文本大小无效');try{await writeNewFile(destination,Buffer.from(content));}catch(cause){throw new Error((cause as NodeJS.ErrnoException)?.code==='EEXIST'?'目标文件已存在，请选择新的文件名。':'无法另存为文本文件。');}}
