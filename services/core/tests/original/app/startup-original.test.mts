// All eight original app/runtime_plugins/startup_tests.rs cases; no runtime verification claimed.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {selectNativePackage,selectStartupPackage,runStartupPurge,startupCatalogError} from '../../../src/app/runtime-plugins.mts';
import {NativeHostError} from '../../../src/runtime-plugins/native/diagnostics.mts';import {NativeProfile} from '../../../src/runtime-plugins/native/profile.mts';
import {acceptTrashCleanup} from '../../../src/runtime-plugins/native/package.mts';import {TrashCleanupResources} from '../../../src/runtime-plugins/literature-trash-cleanup/index.mts';
import {CAPABILITY_ID} from '@research-assistant/workbench-backend-sdk/trash-cleanup';import {encodeJsonValue,isJsonObject,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Fixture,fs,path,RuntimePluginCatalog,unexpectedPurge,bounded} from './startup-fixture.mts';
function object(v:JsonValue|undefined):Record<string,JsonValue>{assert.ok(isJsonObject(v));return v;}
test('each_native_profile_selects_only_its_exact_unique_deployed_package',()=>{
 const packages=[{packageKey:'a'.repeat(64),manifest:{id:'literature_library',provides:[{id:NativeProfile.capability(NativeProfile.NoteTraceDecision),version:1}]}},{packageKey:'b'.repeat(64),manifest:{id:'writing_projects',provides:[{id:NativeProfile.capability(NativeProfile.WritingProjects),version:1}]}},{packageKey:'c'.repeat(64),manifest:{id:'note_manager',provides:[]}}];
 for(const[profile,key]of[[NativeProfile.NoteTraceDecision,'a'],[NativeProfile.WritingProjects,'b']]as const){assert.equal(selectNativePackage(packages,profile),key.repeat(64));assert.equal(selectNativePackage(packages.slice(2),profile),null);const duplicated=['d','e'].map(key=>({packageKey:key.repeat(64),manifest:{id:'other',provides:[{id:NativeProfile.capability(profile),version:1}]}}));assert.throws(()=>selectNativePackage(duplicated,profile),cause=>cause instanceof NativeHostError&&cause.code==='plugin_host_package_ambiguous'&&cause.pluginId===NativeProfile.pluginId(profile));}
});
test('absent_literature_is_a_successful_no_provider_for_core_notes_and_writing',async()=>{
 await using fixture=await Fixture.new();await fs.rm(path.join(fixture.root,'literature'),{recursive:true});for(const id of['note_manager','writing_projects']){const directory=path.join(fixture.root,id);await fs.mkdir(directory);await fs.writeFile(path.join(directory,'entry.js'),"throw Error('never executed')");await fs.writeFile(path.join(directory,'manifest.json'),encodeJsonValue({id,entry:'entry.js',styles:[]}));}
 for(const catalog of[new RuntimePluginCatalog(null),new RuntimePluginCatalog(fixture.root)])assert.deepEqual(await runStartupPurge(catalog,unexpectedPurge),{kind:'NoProvider'});
});
test('unique_provider_uses_its_exact_content_key',async()=>{await using fixture=await Fixture.new();const key=await fixture.key(),result=await runStartupPurge(fixture.catalog,async actual=>{assert.equal(actual,key);});assert.deepEqual(result,{kind:'Completed',packageKey:key});});
test('duplicate_including_identical_package_keys_is_never_a_first_or_latest_selection',async()=>{
 await using fixture=await Fixture.new();const original=path.join(fixture.root,'literature'),duplicate=path.join(fixture.root,'literature-copy');await fs.mkdir(path.join(duplicate,'data'),{recursive:true});for(const name of['manifest.json','host'])await fs.copyFile(path.join(original,name),path.join(duplicate,name));const listing=await fixture.catalog.discover();assert.equal(listing.packages.length,2);assert.equal(listing.packages[0]?.packageKey,listing.packages[1]?.packageKey);
 await assert.rejects(runStartupPurge(fixture.catalog,unexpectedPurge),cause=>cause instanceof NativeHostError&&cause.code==='plugin_host_package_ambiguous'&&cause.pluginId==='literature_library'&&cause.packageKey===null&&cause.instanceId===null&&cause.requestId===null);await fixture.manifest(v=>{v.version='9.0.0';});await assert.rejects(runStartupPurge(fixture.catalog,unexpectedPurge),cause=>cause instanceof NativeHostError&&cause.code==='plugin_host_package_ambiguous');
});
test('missing_capability_and_invalid_profile_fail_before_any_purge_effect',async()=>{
 const cases:readonly[((v:Record<string,JsonValue>)=>void),string][]=[
  [v=>{assert.ok(Array.isArray(v.provides));v.provides=v.provides.filter(c=>object(c).id!==CAPABILITY_ID);},'plugin_host_capability_unavailable'],
  [v=>{object(v.native).protocolVersion=1n;},'plugin_host_protocol_incompatible'],
  [v=>{object(v.dependencies).required=[{id:'other',version:1n}];},'plugin_host_profile_unsupported']
 ];
 for(const[mutation,expectedCode]of cases){await using fixture=await Fixture.new();await fixture.manifest(mutation);const key=await fixture.key();await assert.rejects(runStartupPurge(fixture.catalog,unexpectedPurge),cause=>cause instanceof NativeHostError&&cause.code===expectedCode&&cause.packageKey===key&&cause.instanceId===null&&cause.requestId===null);}
});
test('changed_fixed_resource_is_rejected_by_the_actual_cleanup_loader',async()=>{
 await using fixture=await Fixture.new();await fixture.copyResources();const catalog=fixture.catalog,directory=path.join(fixture.root,'literature');await assert.rejects(runStartupPurge(catalog,async key=>{const accepted=await acceptTrashCleanup(catalog,key),resource=path.join(directory,'data/trash-cleanup-root.v1.sql'),bytes=await fs.readFile(resource);await fs.writeFile(resource,Buffer.concat([bytes,Buffer.from('\n')]));try{await TrashCleanupResources.load(catalog,accepted);}catch(cause){throw startupCatalogError(cause);}}),cause=>cause instanceof NativeHostError&&cause.code==='runtime_plugin_resource_changed'&&cause.instanceId===null&&cause.requestId===null);
});
test('caller_continues_to_gc_only_after_purge_settles_and_logs_failures_first',async()=>{
 for(const fail of[false,true]){await using fixture=await Fixture.new();const events:string[]=[],entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let finished=false;
  const run=(async()=>{const result=await runStartupPurge(fixture.catalog,async()=>{events.push('purge-start');entered.resolve();await release.promise;events.push('purge-settled');if(fail)throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'storage_error','safe original cause');}).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));if(!result.ok){assert.ok(result.error instanceof NativeHostError);events.push(`log:${result.error.code}:${result.error.message}`);}events.push('gc-schedule');return result;})().finally(()=>{finished=true;});
  await bounded(entered.promise);assert.deepEqual(events,['purge-start']);assert.equal(finished,false);release.resolve();const result=await bounded(run);assert.deepEqual(events,fail?['purge-start','purge-settled','log:storage_error:safe original cause','gc-schedule']:['purge-start','purge-settled','gc-schedule']);assert.equal(!result.ok,fail);
 }
});
test('provider_identity_is_exact_without_id_or_version_normalization',()=>{assert.equal(selectStartupPackage([{packageKey:'a'.repeat(64),manifest:{id:' literature_library',version:'9.0.0'}}]),null);});
