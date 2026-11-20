import {observeSql} from '../../storage/sql-authorizer.mts';
import {integer as sqlInteger,text as sqlText,optionalText as sqlOptionalText} from '../../storage/sql-values.mts';
import type {BindValue} from '@appthreat/sqlite3';
// Original nal_query_check.rs: complete real Native/Core singleton query checks.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {ContentSerde,StoredSerde,StoredRowSerde,storedRowDecode,savePlanEncode,type Content,type Stored,type StoredRow} from '@research-assistant/workbench-backend-sdk/nal-query';
import {encodeJsonValue,decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {NativeHostError,NativeHostErrorSerde} from '../../runtime-plugins/native/diagnostics.mts';
function content():Content{return ContentSerde.decode(encodeJsonValue({definitions:[{id:'parent',name:'合成父查询',conditions:[{subject:{kind:'variable',name:'x'},predicate:{kind:'concept',id:'synthetic-domain'}}]},{id:'child',name:'嵌套查询',parentId:'parent',outputVariables:['x'],outputMode:'all',conditions:[{kind:'group',connector:'disjunction',children:[{copula:'implication',subject:{kind:'statement',subject:{kind:'variable',name:'x'},predicate:{kind:'paper',id:'synthetic-paper'}},predicate:{kind:'concept',id:'synthetic-result'}},{kind:'group',connector:'conjunction',children:[{subject:{kind:'product',terms:[{kind:'variable',name:'x'},{kind:'concept',id:'synthetic-domain'}]},predicate:{kind:'concept',id:'synthetic-relation'}}]}]}]}],cache:{version:0n,opaque:[null,false,'synthetic']},legacyImported:true}));}
async function read(store:AppStore,service:LiteratureTraceService,key:string):Promise<Stored>{return service.readNalQueries(store.sharedAgentConnection(),key);}
async function attempt<Value>(operation:()=>Promise<Value>):Promise<{ok:true;value:Value}|{ok:false;error:NativeHostError}>{try{return{ok:true,value:await operation()};}catch(error){return{ok:false,error:error as NativeHostError};}}
function failure<Value>(result:{ok:true;value:Value}|{ok:false;error:NativeHostError},message:string):NativeHostError{if(result.ok)throw new Error(message);return result.error;}
const errorValue=(error:NativeHostError):JsonValue=>decodeJsonValue(NativeHostErrorSerde.encode(error));
async function exec(store:AppStore,sql:string,values:readonly BindValue[]=[]):Promise<void>{const db=await store.connection();try{if(values.length)await db.raw.run(sql,[...values]);else await db.raw.exec(sql);}finally{await db.close();}}
export async function run(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
  const initial=await read(store,service,key);if(!rustEqual(initial,{revision:0n,content:{definitions:[],cache:null,legacyImported:false}}))throw new Error('fresh query collection differs from the original singleton migration');
  const firstContent=content(),first=await service.saveNalQueries(store.sharedAgentConnection(),key,structuredClone(firstContent),0n);
  if(!rustEqual(first,{revision:1n,content:firstContent}))throw new Error('native query create did not preserve the complete original Stored shape');
  let updatedContent:Content={...firstContent,definitions:firstContent.definitions.map((definition,i)=>i===1?{...definition,name:'更新后的合成查询'}:definition),cache:{some:{version:-1n,opaque:{members:['synthetic-paper']}}}};
  const updated=await service.saveNalQueries(store.sharedAgentConnection(),key,structuredClone(updatedContent),1n);if(!rustEqual(updated,{revision:2n,content:updatedContent}))throw new Error('native query update did not retain complete definitions/cache');
  const stale=failure(await attempt(()=>service.saveNalQueries(store.sharedAgentConnection(),key,content(),1n)),'stale query save unexpectedly committed');
  if(stale.code!=='invalid_input'||stale.message!=='查询集合已变化，请重试'||!rustEqual(stale.queryOutcome,{status:'rolledBack'})||stale.queryExpectedRevision!==1n||stale.instanceId===null||stale.requestId===null||!rustEqual(await read(store,service,key),updated))throw new Error(`query CAS rejection lost its rollback/identity: ${String(stale)}`);
  const attempts=new BigUint64Array(new SharedArrayBuffer(8));
  const auth=await store.connection();try{await observeSql(auth.raw,[{action:22,argument1:'BEGIN',decision:'deny',count:{buffer:attempts.buffer,index:0}}]);}finally{await auth.close();}
  const invalidContent:Content={...updatedContent,definitions:updatedContent.definitions.map((definition,i)=>i===0?{...definition,name:''}:definition)};
  const invalidResult=await attempt(()=>service.saveNalQueries(store.sharedAgentConnection(),key,invalidContent,2n)),invalidBeginAttempts=Atomics.load(attempts,0);
  const deniedResult=await attempt(()=>service.saveNalQueries(store.sharedAgentConnection(),key,structuredClone(updatedContent),2n)),validBeginAttempts=Atomics.load(attempts,0);
  const clear=await store.connection();try{await observeSql(clear.raw,null);}finally{await clear.close();}
  const invalid=failure(invalidResult,'invalid query unexpectedly committed'),denied=failure(deniedResult,'denied BEGIN unexpectedly succeeded');
  if(invalid.code!=='invalid_input'||invalid.message!=='查询集合格式无效'||!rustEqual(invalid.queryOutcome,{status:'notStarted'})||invalidBeginAttempts!==0n||denied.code!=='storage_error'||!rustEqual(denied.queryOutcome,{status:'notStarted'})||validBeginAttempts!==1n||!rustEqual(await read(store,service,key),updated))throw new Error(`native query validation/BEGIN order changed: invalid=${String(invalid)}; denied=${String(denied)}; attempts=${invalidBeginAttempts}/${validBeginAttempts}`);
  await exec(store,"create temp trigger synthetic_query_corrupt after update on nal_query_collections begin update nal_query_collections set definitions='null' where id=1;end;");
  const corruptResult=await attempt(()=>service.saveNalQueries(store.sharedAgentConnection(),key,structuredClone(updatedContent),2n));await exec(store,'drop trigger synthetic_query_corrupt;');
  const corrupt=failure(corruptResult,'invalid structural readback unexpectedly committed');if(corrupt.code!=='invalid_input'||corrupt.message!=='关系数据结构无效'||!rustEqual(corrupt.queryOutcome,{status:'rolledBack'})||corrupt.message.includes('查询集合已变化')||!rustEqual(await read(store,service,key),updated))throw new Error(`query precommit structural decode did not roll back: ${String(corrupt)}`);
  const legacy:Stored={...updated,content:{...updated.content,definitions:updated.content.definitions.map((definition,i)=>i===0?{...definition,name:''}:definition)}},originalJson=savePlanEncode(updated.content).definitionsJson;
  await exec(store,'update nal_query_collections set definitions=?1 where id=1',[savePlanEncode(legacy.content).definitionsJson]);const legacyResult=await attempt(()=>read(store,service,key));await exec(store,'update nal_query_collections set definitions=?1 where id=1',[originalJson]);if(!legacyResult.ok)throw legacyResult.error;if(!rustEqual(legacyResult.value,legacy))throw new Error('native query read added semantic validation to an existing legacy row');
  updatedContent={...updatedContent,cache:{some:{syntheticFinal:true,version:3n}}};const finalStored=await service.saveNalQueries(store.sharedAgentConnection(),key,structuredClone(updatedContent),2n);
  if(!rustEqual(finalStored,{revision:3n,content:updatedContent})||!rustEqual(await read(store,service,key),finalStored))throw new Error('query retry after confirmed rollback did not save exactly once');
  const nullContent:Content={...finalStored.content,cache:{some:null}},nullStored=await service.saveNalQueries(store.sharedAgentConnection(),key,structuredClone(nullContent),3n),storedRow=await rawRow(store);
  if(!rustEqual(nullStored,{revision:4n,content:nullContent})||!rustEqual(await read(store,service,key),nullStored)||storedRow.cacheJson!=='null'||!rustEqual(storedRowDecode(structuredClone(storedRow)),nullStored))throw new Error('typed Some(JSON null) query save was changed to SQL NULL');
  return{stored:decodeJsonValue(StoredSerde.encode(nullStored)),storedRow:decodeJsonValue(StoredRowSerde.encode(storedRow)),initialRevision:initial.revision,completeStoredCompared:true,staleCas:errorValue(stale),staleDidNotWrite:true,invalidBeforeBegin:errorValue(invalid),invalidBeginAttempts,validBeginWasDenied:errorValue(denied),validBeginAttempts,structuralDecodeRollback:errorValue(corrupt),readOnlyStructuralLegacyRow:true,successfulSaveAfterRollback:true,typedSomeNullPreserved:true,coreOnly:true};
}
export async function reopen(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{
  const original=decodeJsonValue(await readFile(join(directory,'receipt.json'))) as Record<string,JsonValue>,expectedRow=StoredRowSerde.decode(encodeJsonValue(original.storedRow!)),expected=storedRowDecode(structuredClone(expectedRow)),actual=await read(store,service,key),actualRow=await rawRow(store);
  if(!rustEqual(actual,expected)||actual.revision!==4n||!rustEqual(actualRow,expectedRow)||actualRow.cacheJson!=='null'||!rustEqual(actual.content.cache,{some:null})||!rustEqual(decodeJsonValue(StoredSerde.encode(expected)),original.stored))throw new Error('cold-reopened Core query collection differs from the committed complete Stored');
  const db=await store.connection();let count;try{count=(await db.raw.get('select count(*) as count from nal_query_collections'))?.count;}finally{await db.close();}
  if(count!==1n&&count!==1)throw new Error('cold-reopened query collection lost its original singleton');
  return{originalReceipt:'receipt.json',stored:decodeJsonValue(StoredSerde.encode(actual)),storedRow:decodeJsonValue(StoredRowSerde.encode(actualRow)),sameCompleteStored:true,sameRawStoredRow:true,typedSomeNullPreserved:true,singletonRows:typeof count==='bigint'?count:BigInt(count),seededOrReplayed:false,coreOnly:true};
}
async function rawRow(store:AppStore):Promise<StoredRow>{const db=await store.connection();try{const row=await db.raw.get('select revision,definitions,cache,legacy_imported from nal_query_collections where id=1');if(!row)throw new Error('Query returned no rows');return{revision:sqlInteger(row.revision),definitionsJson:sqlText(row.definitions),cacheJson:sqlOptionalText(row.cache),legacyImported:sqlInteger(row.legacy_imported)!==0n};}finally{await db.close();}}
