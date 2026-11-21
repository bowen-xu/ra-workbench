import {record as requireFixtureRecord} from "../../serde-value.mts";
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Original literature_retrieval/execute/tests.rs: real state, SQL and decode order. */
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,readdir,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {decodeJsonValue,encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decodeTraceMatchKinds} from '@research-assistant/workbench-backend-sdk/concept-retrieval';
import {literatureFixture,TempDir,object,array} from '../native/package-original-fixture.mts';
import {AppStore} from '../../../../src/storage/index.mts';
import {sources as coreSources} from '../../../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../../../src/notes/catalog/node-runtime.mts';
import {AppStorePorts} from '../../../../src/storage/ports.mts';
import {RuntimeEvents} from '../../../../src/runtime-events.mts';
import {acceptConceptRetrieval} from '../../../../src/runtime-plugins/native/package.mts';
import {State,consume} from '../../../../src/runtime-plugins/literature-retrieval/execute.mts';
import {RetrievalResources} from '../../../../src/runtime-plugins/literature-retrieval/resources.mts';
import * as traceRead from '../../../../src/runtime-plugins/literature-retrieval/trace-read.mts';
import {Error as RetrievalError} from '../../../../src/runtime-plugins/literature-retrieval/failure.mts';
import {ConceptRetrievalError} from '../../../../src/ai/knowledge-contracts.mts';
import {PluginDataError} from '../../../../src/data-interface/plugin-resources.mts';
import {rejected} from './fixture.mts';
async function fixture(t:TestContext) {
  const package_=await literatureFixture(t,Buffer.from('#!/bin/sh\nexit 42\n')),directory=join(package_.root.path,'writing'),manifest=join(directory,'manifest.json');
  const value=object(decodeJsonValue(await readFile(manifest))); array(value.provides).push({id:'literature.concept-retrieval',version:1n}); await writeFile(manifest,encodeJsonValue(value));
  const source=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/'); let copied=0;
  for(const file of await readdir(source))if(file.startsWith('concept-retrieval-')) {await copyFile(join(source,file),join(directory,'data',file));copied++;} assert.equal(copied,19);
  const selected=(await package_.catalog.discover()).packages[0];assert.ok(selected);const accepted=await acceptConceptRetrieval(package_.catalog,selected.packageKey),resources=await RetrievalResources.load(package_.catalog,accepted);
  await using cleanup = new AsyncDisposableStack();
  const data = await TempDir.create(); cleanup.use(data);
  const runtime = await openNoteProjectionRuntime(); cleanup.defer(async () => {runtime.close();});
  // The original default App sources and projection owner remain real.
  const store=await AppStore.openWithPaths({dataDirectory:data.path,agentConfigurationDirectory:join(data.path,'configuration')},AppStorePorts.withEvents(new RuntimeEvents(()=>{}),{...coreSources(), noteProjectionRuntime: runtime}));
  cleanup.defer(() => store.sharedAgentConnection().close());
  await using guard=await store.connection();await guard.raw.exec("insert into concepts(id,label,explanation,disambiguation,domain,tradition,period,provenance_kind,revision,created_at,updated_at) values('first','First','','','','','','human_original',1,'now','now'),('second','Second','','','','','','human_original',1,'now','now');");
  const owner = cleanup.move(); t.after(() => owner.disposeAsync());
  return {state:new State(store,resources,'trace',null,'query','query','a'.repeat(64))};
}
function reply() {return [{stage:'rejected',message:'native refusal'},{packageKey:'a'.repeat(64),instanceId:randomUUID(),nativeRequestId:randomUUID()}] as const;}
test('complete_prefix_rechecks_changed_and_previously_missing_rows_before_native_rejection',async t=>{
  for(const sql of ["update concepts set label='Changed' where id='first'","insert into concepts(id,label,explanation,disambiguation,domain,tradition,period,provenance_kind,revision,created_at,updated_at) values('missing','Appeared','','','','','','human_original',1,'now','now')"]) {
    const f=await fixture(t);await using guard=await f.state.store.connection();const db=guard.raw;for(const id of ['first','missing'])await f.state.resources.capture(db,f.state.reads,'concept-identity',[{kind:'text',value:id}]);
    const initial=await rejected(consume(db,f.state,reply()));assert.ok(initial instanceof RetrievalError&&initial.kind==='Rejected');await db.exec(sql);
    const error=await rejected(consume(db,f.state,reply()));assert.ok(error instanceof RetrievalError&&error.kind==='Data');assert.ok(error.detail instanceof PluginDataError);assert.equal(error.detail.code,'plugin_data_snapshot_changed');
    const wire=error.intoWire('client','trace','read','notStarted');assert.equal(requireFixtureRecord(wire.nativeFailure).kind,'sourceData');assert.ok(!('nativeRequestId' in requireFixtureRecord(wire.nativeFailure)));assert.equal((!db.inTransaction),true);
  }
});
async function seedTrace(f:Awaited<ReturnType<typeof fixture>>) {await using guard=await f.state.store.connection();const db=guard.raw;await db.run("insert into concept_retrieval_traces(id,query_sha256,status,config_json,context_text,context_sha256,seed_count,edge_count,source_count,external_paper_count,created_at,expires_at) values('trace',?1,'previewed','{\"semanticStatus\":\"used\"}','context',?1,2,0,0,0,'now','future')",['a'.repeat(64)]);}
function bits32(value:number) {const view=new DataView(new ArrayBuffer(4));view.setFloat32(0,value,true);return view.getUint32(0,true);}
function bits64(value:number) {const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,value,true);return view.getBigUint64(0,true);}
test('stored_float_decoding_preserves_original_f32_f64_and_null_behavior',async t=>{
  const f=await fixture(t);await seedTrace(f);await using guard=await f.state.store.connection();const db=guard.raw;await db.exec('pragma ignore_check_constraints=on;');
  const samples:readonly (readonly[number|null,number])[]=[[null,1],[-0,2.2250738585072014e-308],[Infinity,Infinity],[0.123456789,0.123456789]];
  for(const [distance,score] of samples) {await db.run('delete from concept_retrieval_trace_seeds',[]);await db.run("insert into concept_retrieval_trace_seeds(trace_id,concept_id,concept_revision,label,preferred_term,matched_by_json,ordinal,lexical_rank,vector_distance,rrf_score) values('trace','first',1,'First','','[\"lexical\"]',0,1,?1,?2)",[distance,score]);
    const actual=await traceRead.read(db,f.state.resources,'trace');assert.ok(actual.seeds[0]);assert.equal(actual.seeds[0].vectorDistance===null?null:bits32(actual.seeds[0].vectorDistance),distance===null?null:bits32(Math.fround(distance)));assert.equal(bits64(actual.seeds[0].rrfScore),bits64(score));
  }assert.equal((!db.inTransaction),true);
});
test('stored_first_row_domain_error_precedes_later_row_sql_conversion_error',async t=>{
  const f=await fixture(t);await seedTrace(f);await using guard=await f.state.store.connection();const db=guard.raw;await db.exec("insert into concept_retrieval_trace_seeds(trace_id,concept_id,concept_revision,label,preferred_term,matched_by_json,ordinal,lexical_rank,rrf_score) values('trace','first',1,'First','','[]',0,1,1.0),('trace','second',1,x'01','','[\"lexical\"]',1,1,1.0);");
  const decoding=await rejected(Promise.resolve().then(()=>decodeTraceMatchKinds('[]')));assert.ok(decoding instanceof globalThis.Error);const expected=new ConceptRetrievalError('InvalidInput',decoding.message);
  const actual=await rejected(traceRead.read(db,f.state.resources,'trace'));assert.ok(actual instanceof RetrievalError);assert.equal(expected.kind,'InvalidInput');const wire=actual.intoWire(null,'trace','read','notStarted');assert.equal(wire.message,expected.toString());assert.equal(wire.code,'invalid_input');assert.ok(!('nativeFailure' in wire));
});
