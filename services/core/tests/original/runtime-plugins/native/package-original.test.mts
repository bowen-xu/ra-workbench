import {stagePackage as stage, stagePackageFor as stageFor} from './package-staging-original-node.mts';
import {must} from '../../agent/model-contracts-original/fixture.mts';
/** Native package tests for the retained profiles; no plugin private implementation. */
import assert from'node:assert/strict';import test from'node:test';import fs from'node:fs/promises';import path from'node:path';import{decodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{RuntimePluginCatalog,RuntimePluginListingSerde}from'../../../../src/runtime-plugins/index.mts';import{accept}from'../../../../src/runtime-plugins/native/package.mts';import{NativeProfile}from'../../../../src/runtime-plugins/native/profile.mts';
import{fixture,literatureFixture,readManifest,writeManifest,object,array,combinedManifest,writeCombinedFiles,discoverKey,failure}from'./package-original-fixture.mts';
test('literature_profile_has_separate_input_cwd_and_cannot_widen_writing_eligibility',async t=>{
 const{catalog,key}=await literatureFixture(t,Buffer.from('#!/bin/sh\nexit 0\n'));assert.equal((await failure(()=>stage(t,catalog,key))).code,'plugin_host_profile_unsupported');const staged=await stageFor(t,catalog,key,NativeProfile.SourceTrace);assert.equal(staged.profile,NativeProfile.SourceTrace);assert.ok(staged.inputDirectory);assert.notEqual(staged.directory.path(),staged.inputDirectory.path());assert.equal(path.basename(staged.executable),NativeProfile.executableName(NativeProfile.SourceTrace));const writing=await fixture(t,Buffer.from('host'));assert.equal((await failure(()=>stageFor(t,writing.catalog,writing.key,NativeProfile.SourceTrace))).pluginId,'native.source');
});
test('literature_execution_profile_rejects_frontend_versions_and_extra_dependencies',async t=>{
 const{root,catalog}=await literatureFixture(t,Buffer.from('host')),file=path.join(root.path,'writing/manifest.json'),original=await readManifest(file);
 for(const mutate of[(v:ReturnType<typeof object>)=>{v.entry='host';},(v:ReturnType<typeof object>)=>{object(v.native).protocolVersion=1n;},(v:ReturnType<typeof object>)=>{object(array(v.provides)[0]).version=2n;},(v:ReturnType<typeof object>)=>{object(v.consumes).optional=[{id:'other',version:1n}];}]){const value=structuredClone(original);mutate(value);await writeManifest(file,value);const key=await discoverKey(catalog);await assert.rejects(stageFor(t,catalog,key,NativeProfile.SourceTrace));}
});
test('structured_validation_is_known_metadata_without_a_core_invocation_or_data_grant',async t=>{
 for(const combined of[false,true]){const{root,catalog}=await literatureFixture(t,Buffer.from('never executed')),file=path.join(root.path,'writing/manifest.json');let manifest=await readManifest(file);if(combined){manifest=combinedManifest(manifest);await writeCombinedFiles(root);}array(manifest.provides).push({id:'literature.structured-validation',version:1n});await writeManifest(file,manifest);const key=await discoverKey(catalog);await accept(catalog,key,NativeProfile.SourceTrace);await assert.rejects(async()=>accept(catalog,key,NativeProfile.Preview));
  for(let variant=0;variant<4;variant++){const value=structuredClone(manifest),declarations=array(value.provides),last=object(declarations[declarations.length-1]);switch(variant){case 0:last.version=2n;break;case 1:last.id='literature.structured-validation.execute-sql';break;case 2:last.sql=true;break;default:declarations.push(structuredClone(last));}await writeManifest(file,value);const selected=await discoverKey(catalog);assert.equal((await failure(async()=>accept(catalog,selected,NativeProfile.SourceTrace))).code,'plugin_host_profile_unsupported');}
 }
});
test('native_only_package_uses_the_same_content_snapshot_without_a_fake_frontend',async t=>{
 const{catalog,key}=await fixture(t,Buffer.from('#!/bin/sh\nexit 0\n')),listing=await catalog.discover();assert.equal(listing.nativeWritingPreview,true);assert.equal('entry'in object(must(listing.packages[0]).manifest),false);const staged=await stage(t,catalog,key);assert.deepEqual(await fs.readFile(staged.executable),Buffer.from('#!/bin/sh\nexit 0\n'));if(process.platform!=='win32'){assert.equal((await fs.stat(staged.directory.path())).mode&0o777,0o700);assert.equal((await fs.stat(staged.executable)).mode&0o777,0o500);}
});
test('catalog_listing_serializes_the_switch_in_the_existing_camelcase_ipc_contract',async t=>{
 const{catalog}=await fixture(t,Buffer.from('host')),enabled=object(decodeJsonValue(RuntimePluginListingSerde.encode(await catalog.discover())));assert.equal(enabled.nativeWritingPreview,true);assert.equal('native_writing_preview'in enabled,false);assert.ok(Array.isArray(enabled.packages));const disabled=object(decodeJsonValue(RuntimePluginListingSerde.encode(await new RuntimePluginCatalog(null).discover())));assert.equal(disabled.nativeWritingPreview,false);assert.deepEqual(disabled.packages,[]);
});
test('version_one_keeps_ignoring_unknown_native_metadata_without_executing_it',async t=>{
 const{root,catalog}=await fixture(t,Buffer.from('original frontend entry'));await writeManifest(path.join(root.path,'writing/manifest.json'),{formatVersion:1n,entry:'host',native:{entry:'/ignored/unknown-metadata'}});const key=await discoverKey(catalog);assert.equal((await failure(()=>stage(t,catalog,key))).code,'plugin_host_profile_unsupported');
});
test('changed_package_is_rejected_but_cannot_change_an_already_staged_instance',async t=>{
 const{root,catalog,key}=await fixture(t,Buffer.from('original')),staged=await stage(t,catalog,key);await fs.writeFile(path.join(root.path,'writing/host'),Buffer.from('changed'));assert.equal((await failure(()=>stage(t,catalog,key))).code,'runtime_plugin_resource_changed');assert.deepEqual(await fs.readFile(staged.executable),Buffer.from('original'));
});
test('unsupported_profile_and_process_options_are_not_execution_authority',async t=>{
 const{root,catalog}=await fixture(t,Buffer.from('host')),file=path.join(root.path,'writing/manifest.json'),original=await readManifest(file),argumentsValue=structuredClone(original),capabilityValue=structuredClone(original),dependencyValue=structuredClone(original);object(argumentsValue.native).args=['--anything'];array(capabilityValue.provides).push({id:'project.sources',version:1n});object(dependencyValue.dependencies).required=[{id:'other',apiVersion:1n}];for(const value of[argumentsValue,capabilityValue,dependencyValue]){await writeManifest(file,value);const key=await discoverKey(catalog);assert.equal((await failure(()=>stage(t,catalog,key))).code,'plugin_host_profile_unsupported');}
});
