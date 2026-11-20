import {NativeHostError} from '../../runtime-plugins/native/diagnostics.mts';
// Original coherent app/literature_catalog_check/catalog_reads.rs acceptance.
import {createHash} from 'node:crypto';
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {CatalogItemSerde,type CatalogItem,type CatalogRequest} from '@research-assistant/workbench-backend-sdk/catalog';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import * as fixture from './fixture.mts';
const ids=(items:readonly CatalogItem[]):string[]=>items.map(item=>item.id);
export async function check(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
  const input=()=>({query:'synthetic absent trace',row:null}),initial=await service.decide(key,input());
  if(!rustEqual(initial.decision,{status:'rejected',reason:'not_found'}))throw new Error('original trace decision changed before catalog reads');
  const list=(query:string|null):CatalogRequest=>({kind:'list',query}),read=(request:CatalogRequest)=>service.readCatalog(store.sharedAgentConnection(),key,request),all=await read(list(null));
  if(!rustEqual(ids(all),['paper-new','paper-old'])||!rustEqual(await read(list(' \t ')),all))throw new Error('catalog list order or empty-query semantics changed');
  for(const[query,expected]of [['needle',['paper-new']],['2025',['paper-new']],['absent',[]]] as const){const actual=await read(list(query));if(!rustEqual(ids(actual),expected))throw new Error(`synthetic catalog query ${JSON.stringify(query)}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(ids(actual))}`);}
  const one=await read({kind:'get',id:'paper-new'});
  if(!rustEqual(one,all.slice(0,1))||!rustEqual(decodeJsonValue(CatalogItemSerde.encode(one[0]!)),fixture.expected()))throw new Error('complete catalog DTO differs from the original fields/order/null rules');
  for(const id of ['missing','paper-trashed','paper-archived']){let error;try{await read({kind:'get',id});throw new Error('original expected catalog absence error');}catch(cause){error=cause;}
    if(!(error instanceof NativeHostError))throw error;
    if(error.code!=='not_found'||error.packageKey!==key||error.instanceId===null||error.requestId===null)throw new Error('catalog absence diagnostic lost its identity');
  }
  const large='x'.repeat(64*1024*1024+1),db=await store.connection();try{await db.raw.run("update bibliographic_items set abstract_text=?1 where id='paper-new'",[large]);}finally{await db.close();}
  const output=await read({kind:'get',id:'paper-new'});if(output[0]!.abstractText!==large)throw new Error('large catalog text was truncated');
  const finalTrace=await service.decide(key,input());if(!rustEqual(finalTrace.decision,initial.decision)||finalTrace.instanceId!==initial.instanceId||finalTrace.requestId===initial.requestId)throw new Error('catalog reads replaced or invalidated the original trace host');
  const expected=fixture.expected();return{listOrder:ids(all),serializedFields:expected!==null&&typeof expected==='object'&&!Array.isArray(expected)?BigInt(Object.keys(expected).length):null,searchCases:3n,missingCases:3n,largeTextBytes:BigInt(Buffer.byteLength(large)),largeTextSha256:createHash('sha256').update(large).digest('hex'),sameHostTraceProfile:true,instanceId:initial.instanceId,traceBeforeRequestId:initial.requestId,traceAfterRequestId:finalTrace.requestId,coreOnly:true};
}
