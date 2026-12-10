// Route approved targets without bypassing writing successor or journal recovery barriers.
import type {TextTools} from './index.mts';
import {READ,PATCH} from './index.mts';
import type {ToolCall} from '@research-assistant/agent-core/model';
import {RunError} from '@research-assistant/agent-core/runner';
import type {TextBackend} from '@research-assistant/agent-core/text-patch/backend';
import * as address from '@research-assistant/agent-core/text-patch/address';
import {parse} from '@research-assistant/agent-core/text-patch';
import {validatePath} from '@research-assistant/agent-core/workspace';
import {FileBackend} from './file.mts';
import {NoteBackend} from './note.mts';
import {StructuredBackend} from './structured.mts';
import * as systemDocuments from '../../system-documents/index.mts';
import type {OwnedWritingScope} from '../writing-resources.mts';
import {ResourceTools} from '../context-session/resource-tools.mts';
import {extractNoteAddressIds,observeAddressRoots,observeBlockPages} from '../context-session/note-target-questions.mts';
import * as addresses from './addresses.mts';
import * as journal from './journal.mts';
import {field} from './json.mts';
export async function ensureFileOwnerForCall(self:TextTools,call:ToolCall){const source=self.fileWorkspace;if(source===null)return;const isFile=(path:string)=>path.startsWith('source://writings/')||path.startsWith('workspace/');let needsOwner=false;if(call.name===READ){const path=field(call.arguments,'path');needsOwner=typeof path==='string'&&isFile(path);}else if(call.name===PATCH){const patch=field(call.arguments,'patch');if(typeof patch==='string'){const key=`${self.record.request_id}:${call.callId}`;let clear=false;try{const db=await self.store.connection();try{clear=await journal.lookupSql(db.raw,self.record.conversation_id,key,patch)===null;}finally{await db.close();}}catch{}if(!clear)return;try{needsOwner=parse(patch).some(hunk=>isFile(hunk.path)||hunk.kind==='updateFile'&&hunk.movePath!==null&&isFile(hunk.movePath));}catch{}}}if(needsOwner)try{await source.workspace(self.record);}catch(cause){if(cause instanceof RunError&&(cause.code==='ToolOutcomeUnknown'||cause.code==='ToolOutcomeUnknownDiagnostic'))throw cause;}}
export function fileBackend(self:TextTools){return new FileBackend(self.store,self.record,null,self.fileWorkspace);}
export async function backend(self:TextTools,path:string){return backendWithScope(self,path,null);}
export async function backendWithScope(self:TextTools,path:string,scope:OwnedWritingScope|null):Promise<TextBackend>{if(path.startsWith('source://')){const parts=address.parse(path);if(parts[0]==='agents'){if(parts.slice(1,5).join('/')!=='skills/edit-structured-resources/assets/reading'){systemDocuments.documentIdFromPath(path,self.store.systemDocuments());return new systemDocuments.backend.Backend(self.store,self.record,self.cancellation);}}else if(parts[0]==='assets')throw new Error('找不到文件对象');const tools=new ResourceTools(self.store,self.record,scope);const labels=parts[0]==='writings'||parts[0]==='library'?await tools.labelsFor({callId:'',name:'research_list_sources',namespace:null,arguments:{}} as never):undefined;const inventories=parts[0]==='library'||parts[0]==='agents'?await tools.inventoriesFor():undefined;const ownership=parts[0]==='library'||parts[0]==='agents'?await tools.ownershipFor():undefined;const blockPages=parts[0]==='notes'?await observeBlockPages(self.store,extractNoteAddressIds([path])):undefined;const addressRoots=parts[0]==='writings'||parts[0]==='library'?await observeAddressRoots(self.store,[path]):undefined;const db=await self.store.connection();try{let target:addresses.Target;try{target=await addresses.resolve(db.raw,self.record,path,labels,blockPages,addressRoots);}catch(cause){if(addresses.isNote(path))return new NoteBackend(self.store,self.record,scope);throw cause;}switch(target.kind){case'Note':return new NoteBackend(self.store,self.record,scope);case'File':if(target.path!=='')return fileBackend(self);break;case'Structured':case'TemplateCatalog':return new StructuredBackend(self.store,self.record,inventories,labels,ownership,addressRoots);}throw new Error('resource has no editable text view');}finally{await db.close();}}try{validatePath(path);}catch{throw new Error('invalid legacy path');}if(path.startsWith('workspace/'))return fileBackend(self);if(path.startsWith('notes/'))return new NoteBackend(self.store,self.record,scope);throw new Error('reuse an existing source:// address returned by resource discovery');}
