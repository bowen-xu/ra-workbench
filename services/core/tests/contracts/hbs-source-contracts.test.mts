import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {AppStore} from '../../src/storage/app-store.mts';
import {PRODUCTION_IDENTIFIER} from '../../src/storage/environment.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {RuntimeHbsSources} from '../../src/runtime-plugins/literature-hbs/policy.mts';
import {BoundaryError} from '../../src/hbs-storage/boundary.mts';
import * as resources from '../../src/structured-resources.mts';
import {reviewWith,ReviewRoute} from '../../src/structured-resources/review.mts';
import {readShape,writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';

async function fixture(t:TestContext){
 const parent=path.resolve('.tmp/tests/hbs-source-contracts');await mkdir(parent,{recursive:true});const directory=await mkdtemp(path.join(parent,'case-')),projection=await openNoteProjectionRuntime();
 const store=await AppStore.open({identifier:PRODUCTION_IDENTIFIER,isDebugBuild:false,usesDevelopmentData:false,appDataDirectory:()=>path.join(directory,'data'),appConfigurationDirectory:()=>path.join(directory,'configuration'),runtimeEvents:new RuntimeEvents(()=>{})},{...sources(),noteProjectionRuntime:projection});
 t.after(async()=>{try{await store.sharedAgentConnection().close();}finally{try{projection[Symbol.dispose]();}finally{await rm(directory,{recursive:true,force:true});}}});return{store,directory};
}
test('Native review selection pauses only after real rollback and resumes the original empty selection',async t=>{
 const f=await fixture(t);await using guard=await f.store.connection();const db=guard.raw;
 await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Synthetic','now','now')");
 const created=await resources.ensurePaperResources(db,'paper'),resource=created.find(value=>value.kind==='portrait'),runtime=new RuntimeHbsSources();assert.ok(resource);
 const input={resourceId:resource.id,expectedRevision:resource.revision,requestId:'review-contract:1',conversationId:null,action:'keep',scope:'unreviewed',fieldIds:null} as const;
 let pause:unknown;try{await reviewWith(runtime,db,input,ReviewRoute.Native);assert.fail('selection must suspend');}catch(cause){pause=cause;}
 assert.ok(pause instanceof BoundaryError);assert.equal(pause.kind,'pause');assert.ok(pause.kind==='pause');assert.equal(pause.pause.outcome(),'rolledBack');assert.equal(db.inTransaction,false);
 const need=pause.pause.need();assert.ok(need!==null&&typeof need==='object'&&'kind'in need&&need.kind==='unreviewed');
 assert.deepEqual(await resources.get(db,resource.id),resource);
 const selected={resourceId:resource.id,resourceRevision:resource.revision,pendingFieldIds:[],protectedFieldIds:[],reviewedFieldIds:[]};
 assert.equal(runtime.policy.storeSelection(0n,selected,[]),true);runtime.policy.restart();
 const result=await reviewWith(runtime,db,input,ReviewRoute.Native);assert.equal(result.id,resource.id);assert.equal(result.revision,resource.revision+1n);assert.equal(db.inTransaction,false);
 assert.deepEqual(await reviewWith(runtime,db,input,ReviewRoute.Native),result);
});
test('the restored resource-write service returns the original invalid JSON draft before any native host starts',async t=>{
 const f=await fixture(t),service=new LiteratureTraceService(new RuntimePluginCatalog(f.directory));t.after(()=>service.shutdown());
 const guard=await f.store.connection();let template;try{template=await resources.createTemplate(guard.raw,'Synthetic','create-contract:1',null);}finally{await guard.close();}
 const input={resourceId:template.id,expectedRevision:template.revision,content:'{ raw invalid',requestId:'write-contract:1',conversationId:null,expectedDraftRevision:null,sourceSnapshotId:null,submissionId:null,editorKind:'human'};
 const result=await service.writeResource(f.store,input);assert.equal(result.status,'invalid');assert.equal(result.validationOrigin,null);assert.equal(result.draft?.content,input.content);assert.equal(result.errors[0]?.code,'invalid_json');assert.equal(service.host,null);
 assert.deepEqual(await service.writeResource(f.store,input),result);
});
test('unknown checker JSON is decoded before observation mutation',()=>{
 const input={nested:[9007199254740993n,'retained',null]};const observed=writeShape({kind:'json'},readShape({kind:'json'},input));assert.ok(isJsonObject(observed));assert.deepEqual(observed,input);assert.notEqual(observed,input);
 for(const invalid of[undefined,()=>{},Symbol('not JSON'),{nested:undefined},Number.NaN])assert.throws(()=>readShape({kind:'json'},invalid));
});
