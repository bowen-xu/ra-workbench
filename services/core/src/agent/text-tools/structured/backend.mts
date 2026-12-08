// Structured ports recover original effect receipts before starting another raw-draft write.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {StructuredBackend} from '../structured.mts';
import {targetResult} from '../structured.mts';
import type {TextChange,TargetResult} from '@research-assistant/agent-core/text-patch/backend';
import {decodeJsonValue,encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as journal from '../journal.mts';
import * as patchJournal from '../patch-journal.mts';
import * as receipt from './receipt.mts';
import * as resources from '../../../structured-resources.mts';
import * as configuration from '../../context-session/configuration.mts';
import {observeAddressRoots} from '../../context-session/note-target-questions.mts';
import {TargetsSerde} from '../note/receipt.mts';
import {field,jsonText,errorText} from '../json.mts';
import {TEXT_SQL} from '../original-sql.mts';
export async function read(self:StructuredBackend,path:string,saved:boolean,remember:boolean){self=self.withAddressRoots(self.addressRoots??await observeAddressRoots(self.store,[path]));const db=await self.store.connection();try{const snapshot=await self.snapshot(db.raw,path,saved);if(remember)await journal.remember(db.raw,self.record,snapshot);return snapshot;}finally{await db.close();}}
export async function preflight(self:StructuredBackend,changes:readonly TextChange[]){self=self.withAddressRoots(self.addressRoots??await observeAddressRoots(self.store,changes.map(change=>change.path)));const db=await self.store.connection();try{await self.preflightIn(db.raw,changes);}finally{await db.close();}}
export async function commit(self:StructuredBackend,requestId:string,changes:TextChange[]):Promise<TargetResult[]>{
 changes=structuredClone(changes);
 try{const prior=await self.query(requestId);if(prior!==null)return prior;}catch(cause){return patchJournal.unknownChanges(changes,patchJournal.unavailableReceipt(self.record,requestId,errorText(cause)));}
 self=self.withAddressRoots(self.addressRoots??await observeAddressRoots(self.store,changes.map(change=>change.path)));
 const binding=self.store.nativeNoteTrace();if(binding!==null)return self.commitNative(requestId,changes,binding);
 let observed=changes.some(change=>change.before===null)?await configuration.observeStoredConfiguration(self.store,self.record.conversation_id):undefined;
 let db;try{db=await self.store.connection();}catch(cause){return patchJournal.unknownChanges(changes,patchJournal.queryOwnerDiagnostic(self.record,requestId,cause));}
 try{
  const prior=await self.beginCommit(db.raw,requestId,changes);if(prior!==null)return prior;
  const results:TargetResult[]=[];
  for(const change of changes){
   const prepared=await self.prepareWrite(db.raw,requestId,change,results,null);if(prepared===null)break;
   let outcome;try{outcome=await resources.write(self.store.requireGenerationPolicySource(),self.store.requirePaperReadingSource(),db.raw,prepared.draft);}catch(cause){receipt.appendUnknown(results,prepared.target.path,receipt.uncertain(self.record,requestId,'structured-write',cause));break;}
   let refresh=false;
   if(prepared.target.created&&observed!==undefined&&!('failure'in observed))try{refresh=isDeepStrictEqual(await configuration.readIn(db.raw,self.record.conversation_id),observed.configuration);}catch{}
   if(!await self.publishWrite(db.raw,requestId,prepared.target,outcome,results,observed))break;
   if(refresh&&observed!==undefined&&!('failure'in observed))try{observed={...observed,configuration:await configuration.readIn(db.raw,self.record.conversation_id)};}catch(failure){observed={failure};}
  }
  return self.finishCommit(db.raw,requestId,results);
 }finally{await db.close();}
}
export async function query(self:StructuredBackend,requestId:string):Promise<TargetResult[]|null>{
 let observed:configuration.ConfigurationObservation|undefined,needsObservation=self.store.contextSourceProviders()!==null;
 for(;;){
  let db;try{db=await self.store.connection();}catch(cause){throw new Error(jsonText(patchJournal.queryOwnerDiagnostic(self.record,requestId,cause)));}
  try{
   const sql=TEXT_SQL['structured/backend.rs:query'];let row;
   try{row=await db.raw.get(sql[0],[self.record.conversation_id,requestId]);}catch(cause){throw new Error(jsonText(patchJournal.targetDiagnostic(self.record,requestId,'target-query',cause)));}
   if(row){try{const value=decodeJsonValue(Buffer.from(String(row.results_json))),results=TargetsSerde.decode(encodeJsonValue(field(value,'targets')??null));if(results.length!==0)return results;}catch{}throw new Error(jsonText(patchJournal.unavailableReceipt(self.record,requestId,null)));}
   const operation='text:'+createHash('sha256').update(requestId).digest('hex');let outcome;
   try{outcome=await resources.queryOutcome(db.raw,operation);}catch(cause){throw new Error(jsonText(receipt.uncertain(self.record,requestId,'structured-query',cause)));}
   if(outcome===null)return null;
   try{row=await db.raw.get(sql[1],[`create:${operation}`,self.record.conversation_id]);}catch(cause){throw new Error(jsonText(patchJournal.targetDiagnostic(self.record,requestId,'target-query',cause)));}
   const created=row!==undefined&&Boolean(Object.values(row)[0]);
   if(created&&needsObservation){needsObservation=false;}else{
    let path:string;
    if(created){try{await configuration.addCreatedIn(db.raw,self.record.conversation_id,{kind:'structuredObject',resourceId:outcome.resource.id,access:'readWrite'},self.store.writingResourceSource(),observed);}catch{throw new Error(jsonText(receipt.uncertain(self.record,requestId,'structured-scope',null)));}path='source://agents/skills/edit-structured-resources/assets/reading';}else path=outcome.resource.sourceUri;
    await self.store.notifyStructuredResourceChanged(outcome.resource.id,outcome.resource.paperId);return[await targetResult(db.raw,outcome,path)];
   }
  }finally{await db.close();}
  observed=await configuration.observeStoredConfiguration(self.store,self.record.conversation_id);
 }
}
