// Original catalog_commands/tests.rs: all seven finite metadata contracts.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {readShape,writeShape,type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ActivityRequestSerde,ActivityResponseSerde,ReadRequestSerde,SummaryDto,ListResponseSerde,ListRequest,ListRequestSerde,RenameRequestSerde,BindingDtoSerde} from '../../../../src/agent/catalog-commands.mts';
import {ArchiveRequestSerde} from '../../../../src/agent/catalog-commands/archive.mts';
const from=<T,>(serde:Serde<T>,value:JsonValue)=>readShape(serde.shape,value) as T;
const to=<T,>(serde:Serde<T>,value:T)=>writeShape(serde.shape,value);
const id=(n:number)=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,'0')}`;
test('activity_wire_exposes_only_ids_and_classification_and_rejects_extra_capabilities',()=>{
  assert.equal(from(ActivityRequestSerde,{}).binding,null);assert.throws(()=>from(ActivityRequestSerde,{start:true}));
  assert.deepEqual(to(ActivityResponseSerde,{schemaVersion:1,running:[{id:id(1),internal:true}]}),{schemaVersion:1n,running:[{id:id(1),internal:true}]});
});
test('exact_metadata_request_exposes_only_identity_and_optional_binding',()=>{
  const request=from(ReadRequestSerde,{id:id(1),binding:{kind:'manuscript',resourceId:'one'}});assert.equal(request.binding?.decode().resourceId,'one');
  for(const value of [{id:'bad'},{id:id(1),archived:false},{id:id(1),binding:{kind:'not a kind',resourceId:'one'}}])assert.throws(()=>from(ReadRequestSerde,value));
});
test('archive_requests_use_explicit_boolean_state_and_reject_extra_capabilities',()=>{
  for(const archived of [true,false]){const request=from(ArchiveRequestSerde,{operationId:id(2),id:id(1),archived,expectedWatermark:archived?0n:null});assert.equal(request.id,id(1));assert.equal(request.archived,archived);}
  for(const value of [{operationId:id(2),id:'invalid',archived:true,expectedWatermark:0n},{operationId:id(2),id:id(1),archived:1n,expectedWatermark:0n},{operationId:id(2),id:id(1),archived:true,expectedWatermark:0n,stopTask:true}])assert.throws(()=>from(ArchiveRequestSerde,value));
});
test('metadata_wire_matches_shared_fixture_and_rejects_lossy_counts',()=>{
  const summary={internal:false,id:id(1),title:'研究对话',archived:false,durable_count:4n,created_at:'2026-09-08T00:00:00.000Z',updated_at:'2026-09-08T01:00:00.000Z'};
  const response={schemaVersion:1,conversations:[SummaryDto.tryFrom(summary)],next:{createdAt:summary.created_at,id:summary.id}};
  const expected=decodeJsonValue(readFileSync(new URL('./agent-catalog-v1.json',import.meta.url)));assert.deepEqual(to(ListResponseSerde,response),expected);
  assert.throws(()=>SummaryDto.tryFrom({...summary,durable_count:9_007_199_254_740_992n}));
});
test('metadata_requests_reject_unknown_fields_invalid_ids_and_unbounded_pages',()=>{
  assert.throws(()=>from(RenameRequestSerde,{id:'wrong',expectedTitle:'a',title:'b'}));assert.throws(()=>from(ListRequestSerde,{archived:false,limit:2n,before:null,extra:true}));
  for(const limit of [0,501])assert.throws(()=>new ListRequest(false,null,false,limit,null).query());
  assert.throws(()=>new ListRequest(false,null,false,2,{createdAt:'unexpected',id:id(0)}).query());
});
test('binding_requests_validate_kind_identity_and_optional_filter',()=>{
  for(const kind of ['manuscript','paper','note']){const request=from(ListRequestSerde,{archived:false,limit:10n,before:null,binding:{kind,resourceId:'resource'}});assert.equal(request.query().binding?.resourceId,'resource');}
  // A kind is whatever shape a package may declare (migration 245); the wire refuses only another shape.
  assert.equal(from(BindingDtoSerde,{kind:'shell',resourceId:'x'}).kind,'shell');assert.throws(()=>from(BindingDtoSerde,{kind:'shell script',resourceId:'x'}));assert.throws(()=>from(BindingDtoSerde,{kind:'note',resourceId:''}).decode());assert.equal(from(ListRequestSerde,{archived:false,limit:10n,before:null}).query().binding,null);
});
test('catalog_scope_defaults_to_user_and_explicit_internal_scope_is_preserved',()=>{
  for(const internal of [undefined,false,true]){const value:Record<string,JsonValue>={archived:false,limit:10n,before:null};if(internal!==undefined)value.internal=internal;assert.equal(from(ListRequestSerde,value).query().internal,internal??false);}
  assert.throws(()=>from(ListRequestSerde,{archived:false,limit:10n,before:null,internal:'true'}));
});
