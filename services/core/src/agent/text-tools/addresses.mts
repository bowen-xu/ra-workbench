// Existing source directory identities; backend access checks remain authoritative.
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import * as address from '@research-assistant/agent-core/text-patch/address';
import {validatePath} from '@research-assistant/agent-core/workspace';
import type {Connection} from '../../storage/connection.mts';
import {TEXT_SQL} from './original-sql.mts';
import * as note from './note.mts';
import * as structuredResources from '../../structured-resources.mts';
import {ResourceSerde} from '../context-session/sources/contracts.mts';
import type {LabelAnswers} from '../context-session/label-questions.mts';
import type {AddressRootAnswers,BlockPageAnswers} from '../context-session/note-target-questions.mts';
export type Target={kind:'Note';page:string;parent:string|null}|{kind:'File';project:string;path:string}|{kind:'Paper';id:string}|{kind:'Structured';id:string}|{kind:'TemplateCatalog'};
function observedRoot(labels:LabelAnswers|undefined,writings:boolean,id:string):boolean|undefined{
 if(!labels)return undefined;
 for(const[key,value]of labels){
  try{
   const decoded=ResourceSerde.decode(Buffer.from(key));
   if(decoded.resourceId!==id||decoded.kind.startsWith(writings?'m':'p')!==true)continue;
   if(value instanceof Error)throw value;
   return typeof value==='string';
  }catch(cause){if(cause instanceof Error&&value instanceof Error)throw cause;}
 }
 return undefined;
}
async function noteNode(db:Connection,record:SubmissionRecord,id:string,saved:boolean):Promise<Target|null>{if(!saved){const page=(await note.pending(db,record.conversation_id)).map(note=>note.candidate??note.baseline).find(page=>page?.pageId===id);if(page)return{kind:'Note',page:page.pageId,parent:page.parentId};}const row=await db.get(TEXT_SQL['addresses.rs:note_node'][0],[id]);return row?{kind:'Note',page:String(row.id),parent:row.parent_page_id===null?null:String(row.parent_page_id)}:null;}
async function resolveView(db:Connection,record:SubmissionRecord,source:string,saved:boolean,labels?:LabelAnswers,blockPages?:BlockPageAnswers,addressRoots?:AddressRootAnswers):Promise<Target>{const parts=address.parse(source),root=parts[0],id=parts[1];if(!root||id===undefined)throw new Error('找不到文件对象');let indexStart=2,node:Target;switch(root){case'notes':{let targetId=id;const observedPage=blockPages?.get(id);if(observedPage!==undefined){if(observedPage instanceof Error)throw observedPage;if(observedPage!==null)targetId=observedPage;}else{const page=await db.get(TEXT_SQL['addresses.rs:resolve_view'][0],[id]);if(page)targetId=String(page.page_id);}const found=await noteNode(db,record,targetId,saved);if(!found)throw new Error('找不到文件对象');node=found;break;}case'writings':case'library':{const rootObserved=addressRoots?.get(`${root}:${id}`);if(rootObserved instanceof Error)throw rootObserved;const observed=rootObserved??observedRoot(labels,root==='writings',id);if(observed!==undefined){if(!observed)throw new Error('找不到文件对象');}else{const row=await db.get(TEXT_SQL['addresses.rs:resolve_view'][root==='writings'?1:2],[id]);if(!row||!Boolean(Object.values(row)[0]))throw new Error('找不到文件对象');}node=root==='writings'?{kind:'File',project:id,path:''}:{kind:'Paper',id};break;}case'agents':if(parts.slice(1,5).join('/')!=='skills/edit-structured-resources/assets/reading')throw new Error('找不到文件对象');indexStart=5;node={kind:'TemplateCatalog'};break;default:throw new Error('找不到文件对象');}for(let index=indexStart;index<parts.length;index++){const id=parts[index]!;switch(node.kind){case'TemplateCatalog':{if(!id.endsWith('.json'))throw new Error('找不到文件对象');const templateId=id.slice(0,-5);let resource;try{resource=await structuredResources.getHeader(db,templateId);}catch{throw new Error('template child is unavailable');}if(resource.kind!=='readingTemplate'||resource.paperId!==null)throw new Error('template does not belong to this catalog');node={kind:'Structured',id:templateId};break;}case'Structured':throw new Error('structured object has no child path');case'File':{const path=parts.slice(index).join('/');try{validatePath(path);}catch{throw new Error('invalid project file identity');}return{kind:'File',project:node.project,path};}case'Note':throw new Error('找不到文件对象');case'Paper':{let resource;try{resource=await structuredResources.getHeader(db,id);}catch{throw new Error('找不到文件对象');}if(resource.paperId!==node.id)throw new Error('structured object belongs to another paper');node={kind:'Structured',id};break;}}}return node;}
export function resolve(db:Connection,record:SubmissionRecord,source:string,labels?:LabelAnswers,blockPages?:BlockPageAnswers,addressRoots?:AddressRootAnswers){return resolveView(db,record,source,false,labels,blockPages,addressRoots);}
export function resolveSaved(db:Connection,record:SubmissionRecord,source:string,labels?:LabelAnswers,blockPages?:BlockPageAnswers,addressRoots?:AddressRootAnswers){return resolveView(db,record,source,true,labels,blockPages,addressRoots);}
export function isNote(path:string){if(path.startsWith('notes/'))return true;try{return address.parse(path)[0]==='notes';}catch{return false;}}
