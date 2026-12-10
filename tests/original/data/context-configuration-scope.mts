/** Original actual-package scope regressions; original ignore prerequisite retained. */
import assert from 'node:assert/strict';import{test}from'node:test';import{randomUUID}from'node:crypto';import{realpath}from'node:fs/promises';import path from'node:path';import{fileURLToPath}from'node:url';
import{encodeJsonValue,decodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import type{Resource}from'../../../services/core/src/agent/context-session/sources.mts';import{ResourceSerde}from'../../../services/core/src/agent/context-session/sources.mts';
import*as configuration from'../../../services/core/src/agent/context-session/configuration.mts';import*as groupScope from'../../../services/core/src/agent/context-session/group-scope.mts';
import{ContextSessionError}from'../../../services/core/src/agent/context-session/error.mts';import{ContextCatalogReadError,ContextCatalogFailure}from'../../../services/core/src/agent/context-catalog.mts';
import{WorkspaceScope}from'../../../services/core/src/agent/workspace-resources.mts';import{ScopeResourceResult}from'../../../services/core/src/runtime-plugins/project-files/context/scope.mts';
import{RuntimePluginCatalog}from'../../../services/core/src/runtime-plugins/index.mts';import{NativePreviewService}from'../../../services/core/src/runtime-plugins/native/index.mts';import{Binding}from'../../../services/core/src/runtime-plugins/project-files/context.mts';
import{AppStore}from'../../../services/core/src/storage/app-store.mts';import{ContextConfigurationIntent,ContextConfigurationFailure}from'../../../services/core/src/data-interface/sql-immediate/context-configuration.mts';
import{SqlImmediateFailure}from'../../../services/core/src/data-interface/sql-immediate/types.mts';import{withSqlFault}from'../../../services/core/src/data-interface/sql-immediate/testing-faults.mts';
import{ConfigurationFixture,changeConfiguration}from'../../integration/data-migration-original-configuration-fixture.mts';
const ignored={skip:'requires freshly built independent writing package collection'};
async function binding():Promise<Binding>{
 const configured=process.env['RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES'];assert.ok(configured,'actual independent writing package collection');const root=await realpath(configured);
 const temporary=fileURLToPath(new URL('../../../.tmp/',import.meta.url)),relative=path.relative(temporary,root);assert.ok(relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative));
 const catalog=new RuntimePluginCatalog(root),packages=await catalog.discover();assert.equal(packages.packages.length,1);
 return new Binding(new NativePreviewService(catalog),catalog,packages.packages[0].packageKey);
}
async function scopeFor(value:Binding):Promise<ScopeResourceResult>{try{return new ScopeResourceResult({ok:true,value:await value.scopeResources()});}catch(error){if(!(error instanceof ContextCatalogReadError))throw error;return new ScopeResourceResult({ok:false,error});}}
async function manuscript(f:ConfigurationFixture):Promise<{id:string;intent:ContextConfigurationIntent}>{
 const id=randomUUID();await f.db.withGuard(async guard=>{const sql=guard.raw;
  await sql.run("insert into research_projects(id,title,summary,created_at) values('p','Synthetic','','now')");
  await sql.run("insert into manuscripts(id,project_id,title,created_at,updated_at) values(?1,'p','Synthetic','now','now')",[id]);
  for(const[relative,kind]of[['main.tex','tex'],['refs.bib','bib'],['class.cls','style'],['figure.pdf','image'],['legacy.ranote','tex']])await sql.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,?3,0,?4,'now')",[id,relative,kind,'a'.repeat(64)]);
 });
 const resource:Resource={kind:'manuscript',resourceId:id,newMemberAccess:'readWrite',groupAccess:'readWrite',parts:[]};
 return{id,intent:changeConfiguration(f.intent,{state:{schemaVersion:1n,persistent:[{label:'Synthetic',resource:decodeJsonValue(ResourceSerde.encode(resource))}],temporary:[]}})};
}
function resource(intent:ContextConfigurationIntent):Resource{
 const state=intent.state;assert.ok(state!==null&&typeof state==='object'&&!Array.isArray(state));const persistent=state.persistent;assert.ok(Array.isArray(persistent));const first=persistent[0];assert.ok(first!==null&&typeof first==='object'&&!Array.isArray(first));return ResourceSerde.decode(encodeJsonValue(first.resource));
}
function domain(kind:string):(error:unknown)=>boolean{return error=>error instanceof ContextConfigurationFailure&&error.kind==='Domain'&&error.original instanceof ContextSessionError&&error.original.kind===kind;}

test('actual_scope_saves_original_configuration_and_reads_live_members_with_original_permissions',ignored,async()=>{
 const f=await ConfigurationFixture.create(),{id,intent}=await manuscript(f),scope=await scopeFor(await binding());scope.available();
 const store=(await AppStore.forTestDatabase(f.db,path.join(path.dirname(f.file),'objects'))).withoutStaticWorkspaceContextSources().withNativeWritingContext(await binding());assert.equal(store.workspaceResourceSource(),null);
 const proof=await configuration.saveConfigurationProven(store,intent);assert.equal(proof.operationId,intent.operationId);
 const replay=await f.db.saveContextConfigurationWithScope(intent,WorkspaceScope.Native(scope));assert.equal(replay.operationId,intent.operationId);
 const group=resource(intent);await f.db.withGuard(async guard=>{
  const sql=guard.raw;assert.equal((await configuration.readIn(sql,intent.conversationId))?.revision,1n);
  const parts=await groupScope.partsWithScope(sql,group,WorkspaceScope.Native(scope));assert.deepEqual(parts.map(p=>p.label),['class.cls','legacy.ranote','main.tex','refs.bib']);
  await sql.exec('begin');try{await sql.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'sections/new.tex','tex',0,?2,'now')",[id,'b'.repeat(64)]);assert.ok((await scope.listTextPaths(sql,id)).includes('sections/new.tex'));}finally{await sql.exec('rollback');}
  assert.ok(!(await scope.listTextPaths(sql,id)).includes('sections/new.tex'));
 });
 for(const relative of['new.TEX','nested/ref.BIB','nested/style.CLS','style.bbx','style.cbx'])assert.ok(groupScope.pathAccessWithScope(group,relative,true,WorkspaceScope.Native(scope)));
 for(const relative of['image.pdf','other.ranote','../escape.tex','.git/config'])assert.ok(!groupScope.pathAccessWithScope(group,relative,true,WorkspaceScope.Native(scope)));
 assert.equal(group.kind,'manuscript');if(group.kind!=='manuscript')throw new Error('manuscript');
 const protectedGroup:Resource={kind:'manuscript',resourceId:group.resourceId,newMemberAccess:'readWrite',groupAccess:'readOnly',parts:[{resource:{kind:'manuscriptFile',resourceId:id,path:'main.tex'},label:'main.tex',access:'readWrite',selected:false}]};
 assert.ok(!groupScope.pathAccessWithScope(protectedGroup,'main.tex',false,WorkspaceScope.Native(scope)));assert.ok(!groupScope.pathAccessWithScope(protectedGroup,'new.tex',true,WorkspaceScope.Native(scope)));
 const stale=changeConfiguration(intent,{operationId:randomUUID()});await assert.rejects(f.db.saveContextConfigurationWithScope(stale,WorkspaceScope.Native(scope)),domain('ConfirmationMismatch'));await f.close();
});
test('actual_scope_keeps_original_validation_precedence_and_diagnostic_without_committing',ignored,async()=>{
 const f=await ConfigurationFixture.create(),{intent}=await manuscript(f),good=await binding(),bad=new Binding(good.service,good.catalog,'f'.repeat(64)),scope=await scopeFor(bad);
 assert.throws(()=>scope.available());const invalidState=structuredClone(intent.state);assert.ok(invalidState!==null&&typeof invalidState==='object'&&!Array.isArray(invalidState));const persistent=invalidState.persistent;assert.ok(Array.isArray(persistent));const first=persistent[0];assert.ok(first!==null&&typeof first==='object'&&!Array.isArray(first));first.label='';
 await assert.rejects(f.db.saveContextConfigurationWithScope(changeConfiguration(intent,{state:invalidState}),WorkspaceScope.Native(scope)),domain('InvalidInput'));
 await assert.rejects(f.db.saveContextConfigurationWithScope(intent,WorkspaceScope.Native(scope)),error=>{
  assert.ok(error instanceof ContextConfigurationFailure);assert.equal(error.kind,'Domain');assert.ok(error.original instanceof ContextSessionError);assert.equal(error.original.kind,'NativeCatalogUnavailable');assert.ok(error.original.detail instanceof ContextCatalogFailure);
  assert.equal(error.original.detail.packageKey,bad.packageKey);assert.equal(error.original.detail.phase,'admission');return true;
 });
 assert.equal(await f.db.withGuard(guard=>configuration.readIn(guard.raw,intent.conversationId)),null);assert.equal((await f.db.contextConfigurationStatus(intent)).kind,'noSqlReceipt');
 await f.db.saveContextConfigurationWithScope(intent,WorkspaceScope.Native(await scopeFor(await binding())));await f.close();
});
test('actual_scope_preserves_uncertain_commit_and_original_receipt_after_reopen',ignored,async()=>{
 let f=await ConfigurationFixture.create();const{intent}=await manuscript(f),scope=await scopeFor(await binding());scope.available();
 await assert.rejects(withSqlFault({kind:'afterCommit'},()=>f.db.saveContextConfigurationWithScope(intent,WorkspaceScope.Native(scope))),error=>error instanceof ContextConfigurationFailure&&error.kind==='Storage'&&error.original instanceof SqlImmediateFailure&&error.original.kind==='Unknown');
 f=await f.reopen();const receipt=await f.db.saveContextConfigurationWithScope(intent,WorkspaceScope.Native(scope));assert.equal(receipt.operationId,intent.operationId);
 assert.equal((await f.db.withGuard(guard=>configuration.readIn(guard.raw,intent.conversationId)))?.revision,1n);assert.equal((await f.db.contextConfigurationStatus(intent)).kind,'committed');await f.close();
});
