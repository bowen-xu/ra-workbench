import {main} from '../../src/app/entry.mts';
import {createStartupApplication,type DesktopBootstrapPlatform,type DesktopBuilder,type StartupApplication} from '../../src/app/bootstrap-platform.mts';
import {confirmAppQuit} from '../../src/app/desktop-lifecycle.mts';
import {PeriodicTask} from '../../src/runtime/periodic-task.mts';
import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {BootstrapResources} from '../../src/app/bootstrap-resources.mts';
import {sources} from '../../src/app/core-sources.mts';
import {activeCommandBindings} from '../../src/app/command-bindings.mts';
import {projectionRuntimeFor} from '../../src/notes/catalog/text-projection.mts';
import {NodeNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {createConversation} from '../../src/agent/repository/journal.mts';

async function application(t:TestContext) {
  const parent=resolve('.tmp/stages-3/core-bootstrap');await mkdir(parent,{recursive:true});
  const root=await mkdtemp(join(parent,'app-'));t.after(()=>rm(root,{recursive:true,force:true}));
  return {identifier:'com.bowenxu.research-assistant',isDebugBuild:false,usesDevelopmentData:false,
    appDataDirectory:()=>join(root,'data'),appConfigurationDirectory:()=>join(root,'configuration'),runtimeEvents:new RuntimeEvents(()=>undefined)};
}
const conversation='20000000-0000-4000-8000-000000000001';

test('bootstrap owns one real projection through SQL drain and paired store reopen',async t=>{
  const app=await application(t);await using resources=new BootstrapResources();
  const store=await resources.openStore(app,sources());
  await assert.rejects(resources.openStore(app,sources()),/CORE_BOOTSTRAP_STORE_ALREADY_OPENED/);
  const guard=await store.connection(),projection=projectionRuntimeFor(guard.raw);
  try{
    assert.equal((await guard.raw.get("select ra_note_display_title_v1('', 'quoted', 'fallback') as title"))?.title,'quoted');
    await createConversation(guard.raw,conversation,'bootstrap persisted conversation');
  }finally{await guard.close();}
  const held=await store.connection();let settled=false;
  const closing=resources[Symbol.asyncDispose]().finally(()=>{settled=true;});
  try{await Promise.resolve();assert.equal(settled,false);assert.equal(projection.text.fold('BOOTSTRAP'), 'bootstrap');}finally{await held.close();}
  await closing;assert.throws(()=>projection.text.fold('later'),/note_query_runtime_closed/);
  await resources[Symbol.asyncDispose]();await assert.rejects(resources.openStore(app,sources()),/CORE_BOOTSTRAP_RESOURCES_CLOSED/);
  await using reopenedOwner=new BootstrapResources();const reopened=await reopenedOwner.openStore(app,sources()),db=await reopened.connection();
  try{assert.equal((await db.raw.get('select title from agent_conversations where id=?1',conversation))?.title,'bootstrap persisted conversation');}
  finally{await db.close();}
});

test('a failed production store open releases the already-warmed projection',async t=>{
  const app=await application(t),close=NodeNoteProjectionRuntime.prototype.close;let closed=0;
  t.mock.method(NodeNoteProjectionRuntime.prototype,'close',function(this:NodeNoteProjectionRuntime){closed++;return close.call(this);});
  await using resources=new BootstrapResources();
  await assert.rejects(resources.openStore({...app,identifier:'invalid'},sources()));
  assert.equal(closed,0);await resources[Symbol.asyncDispose]();assert.equal(closed,1);
  await resources[Symbol.asyncDispose]();assert.equal(closed,1);
});

test('shutdown waits for a store open already accepted by the bootstrap owner',async t=>{
  const app=await application(t),resources=new BootstrapResources();
  const opening=resources.openStore(app,sources()),closing=resources[Symbol.asyncDispose]();
  const store=await opening;await closing;
  await assert.rejects(store.connection());
  await assert.rejects(resources.openStore(app,sources()),/CORE_BOOTSTRAP_RESOURCES_CLOSED/);
});


test('bootstrap drains accepted background SQL before closing its borrowed projection',async t=>{
  const app=await application(t),resources=new BootstrapResources(),store=await resources.openStore(app,sources());
  const held=await store.connection(),projection=projectionRuntimeFor(held.raw),entered=Promise.withResolvers<void>();let wrote=false;
  resources.startBackground(()=>new PeriodicTask(async()=>{entered.resolve();const db=await store.connection();try{await createConversation(db.raw,conversation,'background durable operation');wrote=true;}finally{await db.close();}},60*60*1000));
  await entered.promise;let stopped=false;const closing=resources[Symbol.asyncDispose]().finally(()=>{stopped=true;});
  try{await Promise.resolve();assert.equal(stopped,false);assert.equal(projection.text.fold('LIVE'),'live');}finally{await held.close();}
  await closing;assert.equal(wrote,true);assert.throws(()=>projection.text.fold('late'),/note_query_runtime_closed/);
  await using reopenedResources=new BootstrapResources();const reopened=await reopenedResources.openStore(app,sources()),db=await reopened.connection();
  try{assert.equal((await db.raw.get('select title from agent_conversations where id=?1',conversation))?.title,'background durable operation');}finally{await db.close();}
});

test('the original Core entry initializes real service owners and executes save-gated shutdown through finite desktop ports',async t=>{
  const applicationPaths=await application(t),data=applicationPaths.appDataDirectory(),configuration=applicationPaths.appConfigurationDirectory(),root=resolve(data,'..');
  // This case checks Core startup with Docling disabled in persisted settings;
  // it never starts a model process or calls a provider.
  {await using initial=new BootstrapResources();const store=await initial.openStore(applicationPaths,sources()),db=await store.connection();try{await db.raw.run('update docling_settings set enabled=0 where id=1');}finally{await db.close();}}
  const plugins=join(root,'plugins');await mkdir(plugins,{recursive:true});
  const oldDirectory=process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY;process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY=plugins;
  t.after(()=>{if(oldDirectory===undefined)delete process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY;else process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY=oldDirectory;});
  const reports:string[]=[],framework:string[]=[],loaded:string[]=[],events:unknown[]=[];let exit:number|undefined,started:StartupApplication|undefined,projection:ReturnType<typeof projectionRuntimeFor>|undefined;
  const platform:DesktopBootstrapPlatform={
    runtimePluginPlatform:{protocol:{handle(scheme){assert.equal(scheme,'ra-workbench-core');}},resourceDirectory:async()=>join(root,'resources'),appDataDirectory:async()=>data,resolveAsset:async()=>null,configuredHeaders:undefined,report:message=>reports.push(message)},
    defaultContext:()=>null,configureDevelopmentContext:async value=>value,createDevelopmentWindow:async()=>{throw new Error('production profile must not create development windows');},
    installTerminationGuard:async()=>{framework.push('termination');},installQuitMenu:async()=>{framework.push('quit-menu');},installOfficialUpdater:async()=>{framework.push('updater');},startDevelopmentApiHost:async()=>{throw new Error('production profile must not expose development API');},
    defaultBuilder(runtime){let setup:((app:StartupApplication)=>Promise<void>)|undefined;
      const builder:DesktopBuilder={plugin(name){loaded.push(name);return this;},onWindowEvent(){return this;},setup(handler){setup=handler;return this;},invokeHandler(bindings){assert.equal(bindings.length,activeCommandBindings(process.platform).length);return this;},async build(){
        assert.ok(setup);const app=createStartupApplication({identifier:applicationPaths.identifier,version:'0.8.0',isDebugBuild:false,usesDevelopmentData:false,runtimeEvents:new RuntimeEvents((name,payload)=>{events.push({name,payload});}),paths:{data,configuration,cache:join(root,'cache'),home:join(root,'home'),resources:join(root,'resources'),development:root}},runtime,{emit(){},mainWindow:()=>null,exit:code=>{exit=code;},report:message=>reports.push(message)});started=app;await setup(app);
        return {async run(){
          const store=app.state('AppStore'),db=await store.connection();try{projection=projectionRuntimeFor(db.raw);assert.equal(projection.text.fold('CORE'),'core');await createConversation(db.raw,conversation,'original bootstrap');assert.equal((await db.raw.get('select enabled from docling_settings where id=1'))?.enabled,0);}finally{await db.close();}
          assert.equal(app.state('RuntimePluginCatalog'),runtime.catalog);assert.equal(app.state('LiteratureTraceService'),runtime.literatureTrace);assert.equal(app.state('NativePreviewService'),runtime.nativePreview);
          for(const owner of ['AgentModelResolver','DoclingServiceManager','JsonCredentialStore','ContentGcManager','WritingSubmissionService','NoteIndexManager','NoteTransferManager'] as const)assert.ok(app.state(owner));
          assert.equal((await runtime.catalog.discover()).packages.length,0);
          const resources=app.state('BootstrapResources'),stop=resources.stopBackground.bind(resources);let stopped=false;
          t.mock.method(resources,'stopBackground',async()=>{await stop();stopped=true;});
          const database=store.sharedAgentConnection(),close=database.close.bind(database);
          t.mock.method(database,'close',async()=>{assert.ok(stopped,'quit must drain background work before physical SQL close');await close();});
          const owners={sessions:app.state('AgentSessionService'),nativePreview:runtime.nativePreview,literatureTrace:runtime.literatureTrace,browserConnector:app.state('BrowserConnector'),store};
          const failure=new Error('synthetic background drain failure'),prepare=t.mock.method(resources,'stopBackground',async()=>{throw failure;});
          try{await assert.rejects(confirmAppQuit(app,owners),cause=>cause===failure);assert.equal(exit,undefined);const stillOpen=await store.connection();try{assert.equal((await stillOpen.raw.get('select 1 as alive'))?.alive,1);}finally{await stillOpen.close();}}
          finally{prepare.mock.restore();}
          await confirmAppQuit(app,owners);
        }};
      }};return builder;
    },
  };
  try{await main(platform);assert.equal(exit,0);assert.deepEqual(loaded,['process','dialog','clipboard-manager','opener']);assert.ok(framework.includes('updater'));assert.ok(started);const retainedProjection=projection;assert.ok(retainedProjection);assert.throws(()=>retainedProjection.text.fold('closed'),/note_query_runtime_closed/);assert.deepEqual(reports,[]);}
  finally{if(started!==undefined){await started.state('BrowserConnector').shutdown();await started.runtime.catalog[Symbol.asyncDispose]();}}
  await using reopenedOwner=new BootstrapResources();const reopened=await reopenedOwner.openStore(applicationPaths,sources()),db=await reopened.connection();try{assert.equal((await db.raw.get('select title from agent_conversations where id=?1',conversation))?.title,'original bootstrap');}finally{await db.close();}
});


test('a failed physical SQL close retains the borrowed projection and its original cleanup failure',async t=>{
  const app=await application(t),resources=new BootstrapResources(),store=await resources.openStore(app,sources()),db=await store.connection();let projection:ReturnType<typeof projectionRuntimeFor>;
  try{projection=projectionRuntimeFor(db.raw);}finally{await db.close();}
  const database=store.sharedAgentConnection(),close=database.close.bind(database),failure=new Error('synthetic SQL close failure');
  const mocked=t.mock.method(database,'close',async()=>{throw failure;});
  try{await assert.rejects(resources[Symbol.asyncDispose](),cause=>cause===failure);assert.equal(projection.text.fold('STILL LIVE'),'still live');await assert.rejects(resources[Symbol.asyncDispose](),cause=>cause===failure);assert.equal(mocked.mock.callCount(),1);}
  finally{mocked.mock.restore();await close();projection.collation.close();}
});


test('a failed background owner still joins other work and closes real SQL and projection resources',async t=>{
  const app=await application(t),resources=new BootstrapResources(),store=await resources.openStore(app,sources()),db=await store.connection();let projection:ReturnType<typeof projectionRuntimeFor>;
  try{projection=projectionRuntimeFor(db.raw);}finally{await db.close();}
  const failure=new Error('synthetic background cleanup failure'),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let settled=false;
  resources.startBackground(()=>({[Symbol.asyncDispose](){throw failure;}}));
  resources.startBackground(()=>new PeriodicTask(async()=>{entered.resolve();await release.promise;const guard=await store.connection();try{await createConversation(guard.raw,conversation,'joined after another cleanup failed');settled=true;}finally{await guard.close();}},60*60*1000));
  await entered.promise;const closing=assert.rejects(resources[Symbol.asyncDispose](),cause=>cause instanceof AggregateError&&cause.errors[0]===failure);
  try{await Promise.resolve();assert.equal(settled,false);assert.equal(projection.text.fold('LIVE'),'live');}finally{release.resolve();}
  await closing;assert.equal(settled,true);await assert.rejects(store.connection());assert.throws(()=>projection.text.fold('closed'),/note_query_runtime_closed/);
});
