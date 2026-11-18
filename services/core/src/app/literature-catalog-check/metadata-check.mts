// Complete original metadata_check.rs composition; same Native/Core owners.
import{readFile}from'node:fs/promises';
import{join}from'node:path';
import{createHash}from'node:crypto';
import type{AppStore}from'../../storage/index.mts';
import type{LiteratureTraceService}from'../../runtime-plugins/literature-trace/service.mts';
import{CatalogItemSerde,type CatalogItem}from'@research-assistant/workbench-backend-sdk/catalog';
import{CatalogDraftSerde,type CatalogDraft}from'@research-assistant/workbench-backend-sdk/catalog-save';
import{MetadataRequestV1Serde,MetadataResultV1Serde,type MetadataRequestV1,type MetadataResultV1}from'@research-assistant/workbench-backend-sdk/metadata';
import{decodeJsonValue,type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';
import*as fixture from'./metadata-check/fixture.mts';
import*as readback from'./metadata-check/readback.mts';
import*as scenarios from'./metadata-check/scenarios.mts';
import*as failures from'./metadata-check/failures.mts';
export{Mode}from'./metadata-check/entry.mts';
export async function apply(store:AppStore,service:LiteratureTraceService,key:string,note:JsonValue,request:MetadataRequestV1,calls:JsonValue[]):Promise<MetadataResultV1>{const response=await service.applyMetadata(store.sharedAgentConnection(),key,structuredClone(request));await readback.assertNote(store,note);calls.push({request:decodeJsonValue(MetadataRequestV1Serde.encode(request)),response:decodeJsonValue(MetadataResultV1Serde.encode(response)),sqlSnapshot:await readback.snapshot(store)});return response;}
export function item(response:MetadataResultV1):CatalogItem{if(response.kind==='item')return response.item;throw new Error('metadata item request returned Done');}
export function draftFromItem(value:CatalogItem):CatalogDraft{return CatalogDraftSerde.decode(CatalogItemSerde.encode(value));}
export async function run(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
 const note=await fixture.seed(store),initial=await readback.snapshot(store),calls:JsonValue[]=[],verified=await scenarios.run(store,service,key,note,calls),rejected=await failures.run(store,service,key,note);await readback.assertNote(store,note);
 return{noteId:fixture.NOTE,noteDocument:note,initialSql:initial,successfulCalls:calls,verified,rejectedCalls:rejected,successfulCallCount:BigInt(calls.length),rejectedCallCount:BigInt(rejected.length),sqlSnapshot:await readback.snapshot(store),fiveMetadataConsumers:true,hiddenFieldsProjectionNotFoundBound:true,duplicateTagsOriginalConstraintRolledBack:true,fullSecondTransactionFailureKeepsFirstSave:true,rejectFailPreservesPriorAutocommitAndFailEffects:true,successfulCallsExposeRequestIdentity:false,providerCalls:0n,coreOnly:true,snapshotScope:'16 explicit SQL projections with actual timestamps/f64 bits, plus one complete independent Core Note document; not whole database or file bytes',jobFixtureScope:'Synthetic import jobs start interrupted without scheduling; final states are completed/cancelled/interrupted, not queued/running recovery acceptance'};
}
export async function reopen(store:AppStore,_service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{
 const bytes=await readFile(join(directory,'receipt.json')),original=decodeJsonValue(bytes)as Record<string,JsonValue>;
 if(original.status!=='passed-metadata-native-core-only'||original.packageKey!==key||original.shutdown!=='passed'||original.coreOnly!==true||original.fiveMetadataConsumers!==true||original.hiddenFieldsProjectionNotFoundBound!==true||original.duplicateTagsOriginalConstraintRolledBack!==true||original.rejectedCallCount!==7n||original.fullSecondTransactionFailureKeepsFirstSave!==true||original.rejectFailPreservesPriorAutocommitAndFailEffects!==true||original.noteId!==fixture.NOTE)throw new Error('cold metadata check requires its successful original synthetic receipt');
 const before=await readback.snapshot(store),note=await fixture.note(store);if(!rustEqual(before,original.sqlSnapshot)||!rustEqual(note,original.noteDocument))throw new Error('cold SQL/log reopen changed metadata projections or Core Note');await readback.assertNote(store,note);if(!rustEqual(await readback.snapshot(store),before))throw new Error('cold metadata verification changed its fixed SQL projections');
 return{noteId:fixture.NOTE,noteDocument:note,sqlSnapshot:before,originalReceiptSha256:createHash('sha256').update(bytes).digest('hex'),originalReceiptUnchanged:Buffer.from(await readFile(join(directory,'receipt.json'))).equals(bytes),coldReopenNoSeedOrRequestReplay:true,noMetadataCallOrNativeStartDuringReopen:true,temporaryFaultTriggersNotRecreated:true,coreOnly:true,snapshotScope:original.snapshotScope!};
}
