import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {mkdir,writeFile,access} from 'node:fs/promises';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {NodeApplicationHandle,ApplicationHandleError,type AppHandle,type NodeApplicationOptions} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {DEVELOPMENT_IDENTIFIER} from '../../src/storage/environment.mts';
import {createStartupApplication} from '../../src/app/bootstrap-platform.mts';
import {handleRunEvent,type QuitPlatform} from '../../src/app/desktop-lifecycle.mts';
import type {RuntimeComposition} from '../../src/app/runtime-plugins.mts';
import {NativePreviewService} from '../../src/runtime-plugins/native/index.mts';
import {CodexAppServerManager} from '../../src/ai/codex-app-server.mts';
import {AgentModelResolver} from '../../src/agent/model.mts';
import {AgentChatGptAuthentication} from '../../src/agent/authentication/index.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import {WordExplanationManager} from '../../src/ai/word-explanation.mts';
import {cachePath} from '../../src/ai/model-metadata.mts';
import {DoclingServiceManager} from '../../src/docling/manager.mts';
import {DoclingPreparation} from '../../src/docling/preparation.mts';
import {emitProgress} from '../../src/ai/run-manager.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {fixture as sqlFixture} from './attachment-pdf-execution-fixture.mts';
import {fixture as databaseFixture} from './attachment-pdf-execution-fixture.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';

function options(directory:string,sender:(name:string,payload:JsonValue)=>void|Promise<void>=()=>{}):NodeApplicationOptions{return {identifier:DEVELOPMENT_IDENTIFIER,version:'0.8.0',isDebugBuild:true,usesDevelopmentData:true,paths:{data:path.join(directory,'data'),configuration:path.join(directory,'configuration'),cache:path.join(directory,'cache'),home:path.join(directory,'home'),resources:path.join(directory,'resources'),development:path.join(directory,'development')},runtimeEvents:new RuntimeEvents(sender)};}
async function node(t:TestContext){const f=await sqlFixture(t),input=options(f.directory);return {...f,input,app:new NodeApplicationHandle(input)};}
function code(expected:ApplicationHandleError['code']){return (cause:unknown)=>cause instanceof ApplicationHandleError&&cause.code===expected;}

test('application paths retain their explicit owners and resource resolution stays under the configured root',async t=>{
  const f=await node(t);assert.equal(f.app.identifier,f.input.identifier);assert.equal(f.app.version(),f.input.version);assert.equal(f.app.appDataDirectory(),f.input.paths.data);assert.equal(f.app.appConfigurationDirectory(),f.input.paths.configuration);assert.equal(f.app.appConfigDirectory(),f.input.paths.configuration);assert.equal(f.app.appCacheDirectory(),f.input.paths.cache);assert.equal(f.app.homeDirectory(),f.input.paths.home);assert.equal(f.app.developmentDirectory(),f.input.paths.development);assert.equal(f.app.resolveResource('codex/codex'),path.join(f.input.paths.resources,'codex/codex'));
  for(const relative of ['../outside','sub/../../outside','/absolute','bad\0path'])assert.throws(()=>f.app.resolveResource(relative),code('APP_RESOURCE_PATH_INVALID'));
  assert.throws(()=>new NodeApplicationHandle({...f.input,paths:{...f.input.paths,cache:'relative/cache'}}),code('APP_PATH_INVALID'));
});
test('managed services retain exact instances, reject replacement, and distinguish absent optional state',async t=>{
  const f=await node(t),manager=new WordExplanationManager();assert.equal(f.app.tryState('WordExplanationManager'),null);assert.throws(()=>f.app.state('WordExplanationManager'),code('APP_STATE_MISSING'));f.app.manage('WordExplanationManager',manager);assert.equal(f.app.state('WordExplanationManager'),manager);assert.equal(f.app.tryState('WordExplanationManager'),manager);assert.throws(()=>f.app.manage('WordExplanationManager',new WordExplanationManager()),code('APP_STATE_ALREADY_MANAGED'));assert.equal(f.app.state('WordExplanationManager'),manager);
});
test('runtime events preserve exact integer payloads and progress failure remains best effort',async t=>{
  const f=await node(t),events:{name:string;payload:JsonValue}[]=[],app=new NodeApplicationHandle(options(f.directory,(name,payload)=>{events.push({name,payload});}));const value=9007199254740993n;await app.emit('synthetic-event',{value});assert.deepEqual(events,[{name:'synthetic-event',payload:{value}}]);let sequence=value;emitProgress(app,'run',{load:()=>sequence,fetchAdd:add=>{const prior=sequence;sequence+=add;return prior;}});await setImmediate();assert.deepEqual(events[1],{name:'ai-run-progress',payload:{runId:'run',sequence:value+1n}});
  const failure=new Error('synthetic event sink failed'),unavailable=new NodeApplicationHandle(options(f.directory,async()=>{throw failure;}));await assert.rejects(unavailable.emit('synthetic',null),cause=>cause===failure);emitProgress(unavailable,'run',{load:()=>0n,fetchAdd:()=>0n});await setImmediate();
});
for(const bundled of [false,true])test(`Codex manager resolves the original resource/development path without starting a process: bundled=${bundled}`,async t=>{
  const f=await node(t);if(bundled){const resource=f.app.resolveResource('codex/codex');await mkdir(path.dirname(resource),{recursive:true});await writeFile(resource,'synthetic resource marker; never executed');}
  const manager=await CodexAppServerManager.fromApp(f.app);assert.equal(manager.codexPath,bundled?f.app.resolveResource('codex/codex'):path.join(f.app.developmentDirectory(),'.generated/codex/codex'));assert.equal(manager.codexHome,path.join(f.app.appDataDirectory(),'codex'));assert.equal(manager.workRoot,path.join(f.app.appDataDirectory(),'cache/codex-research-work'));await assert.rejects(access(manager.codexHome));
});
test('model configuration consumes concrete cache paths and shares the registered resolver and credential owners',async t=>{
  const f=await node(t),credentials=JsonCredentialStore.fromPath(path.join(f.directory,'never-read-credentials.json')),resolver=AgentModelResolver.fromAppStore(f.store,credentials),codex=await CodexAppServerManager.fromApp(f.app),authentication=AgentChatGptAuthentication.new(codex);resolver.withChatgpt(authentication).withContextMetadata(f.app);f.app.manage('AgentModelResolver',resolver);f.app.manage('JsonCredentialStore',credentials);
  assert.equal(f.app.state('AgentModelResolver'),resolver);assert.equal(f.app.state('JsonCredentialStore'),credentials);assert.equal(resolver.contextMetadata,cachePath(f.app));assert.equal(typeof resolver.contextMetadata,'string');assert.ok(resolver.codexCatalog);assert.equal(resolver.codexCatalog.directory,path.join(f.app.appCacheDirectory(),'llm-model-metadata/codex-models'));assert.equal(resolver.codexCatalog.overrides,path.join(f.app.appConfigurationDirectory(),'model-context-overrides.json'));assert.equal(cachePath(f.app),path.join(f.app.appCacheDirectory(),'llm-model-metadata/models-opencode-ai.json'));await assert.rejects(access(path.join(f.directory,'never-read-credentials.json')));
});
test('optional model caches preserve path-resolution failure without substituting another directory',async t=>{
  const f=await node(t),resolver=AgentModelResolver.fromAppStore(f.store,JsonCredentialStore.fromPath(path.join(f.directory,'never-read.json')));t.mock.method(f.app,'appCacheDirectory',()=>{throw new Error('synthetic cache path unavailable');});assert.equal(cachePath(f.app),null);resolver.withContextMetadata(f.app);assert.equal(resolver.contextMetadata,null);
});
test('Docling consumes the same synchronous application paths without starting its service',async t=>{
  const f=await node(t),manager=await DoclingServiceManager.fromApp(f.app);assert.equal(manager.serviceDirectory,path.join(f.app.homeDirectory(),'.research-assistant/services/docling-rs-v2'));assert.equal(manager.daemonScriptPath,f.app.resolveResource(process.platform === 'win32' ? 'docling/research-docling-daemon.exe' : 'docling/research-docling-daemon'));assert.equal(manager.state.state,'disconnected');assert.equal(manager.session,null);assert.ok(DoclingPreparation.new(manager) instanceof DoclingPreparation);
});
test('startup application binds existing runtime services and delegates the original quit gate through its event owner',async t=>{
  const f=await databaseFixture(t),catalog=new RuntimePluginCatalog(f.directory);t.after(()=>catalog[Symbol.asyncDispose]());const nativePreview=new NativePreviewService(catalog);t.after(()=>nativePreview.shutdown());const runtime:RuntimeComposition={catalog,nativePreview,pluginData:new PluginDataService(catalog),platform:{protocol:{handle:()=>{}},resourceDirectory:async()=>f.directory,appDataDirectory:async()=>f.directory,resolveAsset:async()=>null,configuredHeaders:undefined,report:()=>{}}};
  let exit:number|undefined,report:string|undefined,prevented=0;const window={emit:async()=>{},show:()=>{},focus:()=>{}},events:{name:string;payload:JsonValue}[]=[],platform:QuitPlatform={emit:()=>assert.fail('the bound event transport owns delivery'),mainWindow:()=>window,exit:code=>{exit=code;},report:message=>{report=message;}};
  const app=createStartupApplication(options(f.directory,(name,payload)=>{events.push({name,payload});}),runtime,platform);assert.equal(app.runtime,runtime);assert.equal(app.state('RuntimePluginCatalog'),catalog);assert.equal(app.state('NativePreviewService'),nativePreview);assert.equal(app.mainWindow(),window);app.report('synthetic report');assert.equal(report,'synthetic report');await handleRunEvent(app,{kind:'ExitRequested',code:null,preventExit:()=>{prevented++;}});assert.equal(prevented,1);assert.equal(exit,undefined);assert.deepEqual(events,[{name:'app-quit-request',payload:null}]);app.exit(0);assert.equal(exit,0);
});

/** Compile-only boundary cases: the registry cannot guess an arbitrary service's type. */
function checkServiceTypes(app:AppHandle,models:AgentModelResolver):void{
  app.manage('AgentModelResolver',models);
  // @ts-expect-error Unknown owner names are not part of the application contract.
  app.state('UnknownService');
  // @ts-expect-error Cross-owner replacement must fail even before runtime duplicate checks.
  app.manage('AgentModelResolver',new WordExplanationManager());
}
void checkServiceTypes;
