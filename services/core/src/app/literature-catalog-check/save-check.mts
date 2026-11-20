import {text as sqlText} from '../../storage/sql-values.mts';
// Original save_check.rs: real independent-host manual saves and same database.
import{readFile}from'node:fs/promises';import{join}from'node:path';
import type{AppStore}from'../../storage/index.mts';import type{LiteratureTraceService}from'../../runtime-plugins/literature-trace/service.mts';
import{CatalogDraftSerde,type CatalogDraft}from'@research-assistant/workbench-backend-sdk/catalog-save';import{CatalogItemSerde}from'@research-assistant/workbench-backend-sdk/catalog';
import{encodeJsonValue,decodeJsonValue,type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{normalizeUuid}from'@research-assistant/workbench-backend-sdk/serde';import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';
import{NativeHostError}from'../../runtime-plugins/native/diagnostics.mts';
function draft(id:string|null,title:string):CatalogDraft{return CatalogDraftSerde.decode(encodeJsonValue({id,itemType:'journalArticle',title,issuedYear:2026n,rawBibtex:'@article{native-save}',sourceKind:null,doi:'DOI: 10.1000/Native',abstractText:'  Saved abstract  ',creators:[{familyName:' Family ',givenName:' Given ',role:'author'}],tags:[' Tagged ',' ']}));}
async function failed(action:()=>Promise<unknown>):Promise<NativeHostError>{try{await action();}catch(error){if(error instanceof NativeHostError)return error;throw error;}throw new Error('expected original save failure');}
async function hiddenTitle(store:AppStore):Promise<string>{const db=await store.connection();try{const row=await db.raw.get("select title from bibliographic_items where id='paper-trashed' and trashed_at is not null");if(!row)throw new Error('Query returned no rows');return sqlText(row.title);}finally{await db.close();}}
export async function run(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
 const initial=await service.saveCatalog(store.sharedAgentConnection(),key,draft(null,'  Native saved paper  '));
 if(initial.title!=='Native saved paper'||initial.doi!=='10.1000/Native'||!rustEqual(initial.tags,['Tagged'])||initial.metadataSources.length!==17||initial.metadataSources.some(source=>!source.confirmedByUser)||initial.creators[0]!.familyName!=='Family')throw new Error('native manual save lost original normalization/provenance');
 const id=normalizeUuid(initial.id),update={...draft(id,'  Updated native paper  '),rawBibtex:null},updated=await service.saveCatalog(store.sharedAgentConnection(),key,structuredClone(update));
 if(updated.createdAt!==initial.createdAt||updated.rawBibtex!==initial.rawBibtex)throw new Error('native update lost creation time or existing raw BibTeX');
 const search=await service.readCatalog(store.sharedAgentConnection(),key,{kind:'list',query:'UPDATED'});if(!rustEqual(search.map(item=>item.id),[id]))throw new Error('native saved FTS did not reflect the update');
 const duplicate=await failed(()=>service.saveCatalog(store.sharedAgentConnection(),key,{...update,title:'This must roll back',tags:['Duplicate tag','duplicate tag']}));
 if(duplicate.code!=='storage_error'||!rustEqual(duplicate.saveOutcome,{status:'rolledBack'}))throw new Error(`native duplicate tag did not roll back: ${String(duplicate)}`);
 if(!rustEqual(await service.readCatalog(store.sharedAgentConnection(),key,{kind:'get',id}),[updated]))throw new Error('rolled-back save changed the original item');
 const invalid=await failed(()=>service.saveCatalog(store.sharedAgentConnection(),key,{...draft(null,''),itemType:'unsupported'}));
 if(invalid.code!=='invalid_input'||invalid.message!=='不支持的文献类型：unsupported'||!rustEqual(invalid.saveOutcome,{status:'notStarted'}))throw new Error('native validation changed original type/title priority');
 const empty=await failed(()=>service.saveCatalog(store.sharedAgentConnection(),key,draft(null,' \t ')));
 if(empty.code!=='invalid_input'||empty.message!=='标题不能为空'||!rustEqual(empty.saveOutcome,{status:'notStarted'}))throw new Error('native save changed original empty-title diagnostic');
 const hidden=await failed(()=>service.saveCatalog(store.sharedAgentConnection(),key,draft('paper-trashed','Hidden save committed')));
 if(hidden.code!=='not_found'||!rustEqual(hidden.saveOutcome,{status:'committed',itemId:'paper-trashed'}))throw new Error(`hidden save lost committed outcome: ${String(hidden)}`);
 if(await hiddenTitle(store)!=='Hidden save committed')throw new Error('hidden save was rejected before its original commit');
 return{status:'passed-native-save-only',item:decodeJsonValue(CatalogItemSerde.encode(updated)),createdId:id,duplicateTagRollback:true,validationPriority:true,hiddenCommittedNotFound:true};
}
export async function reopen(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{
 const original=decodeJsonValue(await readFile(join(directory,'receipt.json')))as Record<string,JsonValue>,expected=CatalogItemSerde.decode(encodeJsonValue(original.item!)),items=await service.readCatalog(store.sharedAgentConnection(),key,{kind:'get',id:expected.id});
 if(!rustEqual(items,[expected]))throw new Error('cold-reopened Core catalog differs from the committed item');if(await hiddenTitle(store)!=='Hidden save committed')throw new Error('hidden committed save was lost on reopen');
 return{status:'passed-cold-reopen',originalReceipt:'receipt.json',sameItem:true,hiddenCommitted:true};
}
