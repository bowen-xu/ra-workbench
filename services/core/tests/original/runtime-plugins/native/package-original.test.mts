import {stagePackage as stage} from './package-staging-original-node.mts';
import {must} from '../../agent/model-contracts-original/fixture.mts';
/** Native package tests for the retained profiles; no plugin private implementation. */
import assert from'node:assert/strict';import test from'node:test';import fs from'node:fs/promises';import path from'node:path';import{decodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{RuntimePluginCatalog,RuntimePluginListingSerde}from'../../../../src/runtime-plugins/index.mts';
import{fixture,readManifest,writeManifest,object,array,discoverKey,failure}from'./package-original-fixture.mts';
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
