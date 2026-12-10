import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {READ_CONVERSATION_BINDINGS, READ_CONVERSATION_BINDING_RESOLUTIONS} from '../../src/agent/conversation-bindings.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {AppStore} from '../../src/storage/index.mts';
import {closeDatabase} from '../original/agent/catalog-child-original/sql-fixture.mts';
import {openDatabase, openManaged, temporary} from '../original/agent/command-tail-original/sql-fixture.mts';
import {populateDatabase} from '../original/agent/command-tail-original/reading-submission-fixture.mts';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {attachBundledPackages, attachPluginData, DIRECTORY_VARIABLE, type RuntimeComposition, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {sources} from '../../src/app/core-sources.mts';
import {writePackage} from './plugin-data-fixture.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';

const kind = 'specimen:v2', key = 'a'.repeat(64), otherKey = 'b'.repeat(64);
const declaration = {kind, instructions: 'Synthetic.\n\n', check: {operation: 'scope', capability: 'example.scope'}};
const runner = async (): Promise<never> => {throw new Error('READ_MUST_NOT_INVOKE_PLUGIN');};
const provided = (duplicate = false) => SessionKindProviders.new([
  {pluginId: 'sample-specimens', packageKey: key, submissionKinds: [declaration]},
  ...(duplicate ? [{pluginId: 'other-specimens', packageKey: otherKey, submissionKinds: [declaration]}] : []),
], runner);

async function fixture(t: Parameters<typeof temporary>[0]) {
  const root = temporary(t), sql = await openDatabase(join(root, 'bindings.sqlite'));
  await populateDatabase(sql);
  const store = await AppStore.forTestDatabase(await openManaged(sql, join(root, 'log')), join(root, 'objects'));
  t.after(() => closeDatabase(store.sharedAgentConnection()));
  return store;
}
const context = (store: AppStore) => ({application: {state: (name: string) => {
  assert.equal(name, 'AppStore'); return store;
}}} as unknown as CommandContext);
const dispatch = (store: AppStore, payload: unknown) => dispatchCoreCommand(context(store), 'r1', READ_CONVERSATION_BINDINGS, Buffer.from(JSON.stringify(payload)));
const dispatchResolutions = (store: AppStore, payload: unknown) => dispatchCoreCommand(context(store), 'r1', READ_CONVERSATION_BINDING_RESOLUTIONS, Buffer.from(JSON.stringify(payload)));
const value = (result: Awaited<ReturnType<typeof dispatch>>) => {
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unreachable');
  return decodeJsonValue(result.result.bytes);
};

async function insert(store: AppStore, id: string, rows: readonly {kind: string; resourceId: string}[]) {
  const guard = await store.connection();
  try {
    await guard.raw.run('insert into agent_conversations(id,title) values(?1,?2)', [id, 'Synthetic']);
    for (const row of rows) await guard.raw.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [id, row.kind, row.resourceId]);
  } finally {await guard.close();}
}

test('reads legacy, empty and multiple persisted bindings with only the current unique provider', async t => {
  const raw = await fixture(t), store = raw.withSessionKinds(provided().providers!);
  const empty = randomUUID(), multi = randomUUID();
  await insert(store, empty, []);
  await insert(store, multi, [{kind, resourceId: 'sample-2'}, {kind, resourceId: 'sample-1'}, {kind: 'note', resourceId: 'note-1'}]);
  const legacy = '00000000-0000-0000-0000-000000000001';
  const legacyBinding = value(await dispatch(store, {conversationId: legacy}));
  assert.equal((legacyBinding as {bindings: {provider: unknown}[]}).bindings.length, 1);
  assert.equal((legacyBinding as {bindings: {provider: unknown}[]}).bindings[0]?.provider, null);
  assert.deepEqual(value(await dispatch(store, {conversationId: empty})), {bindings: []});
  const missing = await dispatch(store, {conversationId: randomUUID()});
  assert.equal(missing.ok, false);
  if (!missing.ok && missing.error.kind === 'declared') assert.equal(decodeJsonValue(missing.error.bytes), 'notFound');
  else throw new Error('expected notFound');
  assert.deepEqual(value(await dispatch(store, {conversationId: multi})), {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null},
    {kind, resourceId: 'sample-1', provider: {pluginId: 'sample-specimens', packageKey: key}},
    {kind, resourceId: 'sample-2', provider: {pluginId: 'sample-specimens', packageKey: key}},
  ]});
  assert.deepEqual(value(await dispatch(raw.withSessionKinds(undefined), {conversationId: multi})), {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null}, {kind, resourceId: 'sample-1', provider: null}, {kind, resourceId: 'sample-2', provider: null},
  ]});
  // Even a package claiming a Core-owned kind cannot replace its owner.
  const claimsCore = SessionKindProviders.new([{pluginId: 'claimant', packageKey: key,
    submissionKinds: [{...declaration, kind: 'note'}]}], runner);
  const claimed = value(await dispatch(raw.withSessionKinds(claimsCore.providers!), {conversationId: multi}));
  assert.deepEqual(claimed, {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null}, {kind, resourceId: 'sample-1', provider: null}, {kind, resourceId: 'sample-2', provider: null},
  ]});
  const conflict = provided(true);
  assert.deepEqual(conflict.conflicts, [kind]);
  assert.deepEqual(value(await dispatch(raw.withSessionKinds(conflict.providers ?? undefined), {conversationId: multi})), {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null}, {kind, resourceId: 'sample-1', provider: null}, {kind, resourceId: 'sample-2', provider: null},
  ]});
});

test('rejects malformed input before accessing the store and reports unavailable Core', async () => {
  let accessed = false;
  const unavailable = {application: {state: () => {accessed = true; throw new Error('store unavailable');}}} as unknown as CommandContext;
  for (const input of [{}, {conversationId: 'not-uuid'}, {conversationId: '00000000-0000-0000-0000-000000000000'}, {conversationId: randomUUID(), extra: true}]) {
    const result = await dispatchCoreCommand(unavailable, 'r1', READ_CONVERSATION_BINDINGS, Buffer.from(JSON.stringify(input)));
    assert.equal(result.ok, false);
    if (!result.ok && result.error.kind === 'runtime') assert.equal(result.error.failure.code, 'CORE_COMMAND_ARGUMENTS_INVALID');
    else throw new Error('expected runtime failure');
    assert.equal(accessed, false);
  }
  const result = await dispatchCoreCommand(unavailable, 'r1', READ_CONVERSATION_BINDINGS, Buffer.from(JSON.stringify({conversationId: randomUUID()})));
  assert.equal(result.ok, false);
  if (!result.ok && result.error.kind === 'runtime') assert.equal(result.error.failure.code, 'CORE_COMMAND_UNDECLARED_FAILURE');
  else throw new Error('expected runtime failure');
  assert.equal(accessed, true);
});


test('a failing SQL owner returns an error rather than an empty binding list', async t => {
  const store = await fixture(t), id = randomUUID();
  await insert(store, id, []);
  const guard = await store.connection();
  try {await guard.raw.exec('drop table agent_conversation_bindings');} finally {await guard.close();}
  const result = await dispatch(store, {conversationId: id});
  assert.equal(result.ok, false);
  if (!result.ok && result.error.kind === 'runtime') assert.equal(result.error.failure.code, 'CORE_COMMAND_UNDECLARED_FAILURE');
  else throw new Error('expected runtime failure');
});

test('distinguishes unique, missing, conflicted and incomplete startup snapshots without changing the old wire', async t => {
  const raw = await fixture(t), id = randomUUID(), results = provided(), conflicts = provided(true);
  await insert(raw, id, [{kind,resourceId:'one'},{kind:'note',resourceId:'two'},{kind:'unclaimed',resourceId:'three'}]);
  const complete = raw.withSessionKinds(results.providers!).withSessionKindInventory({complete:true,conflicts:[]});
  const original = value(await dispatch(complete,{conversationId:id}));
  assert.deepEqual(value(await dispatchResolutions(complete,{conversationId:id})),{bindings:[
    {kind:'note',resourceId:'two',status:'core',provider:null},
    {kind,resourceId:'one',status:'provider',provider:{pluginId:'sample-specimens',packageKey:key}},
    {kind:'unclaimed',resourceId:'three',status:'missing',provider:null},
  ]});
  const conflict = raw.withSessionKinds(conflicts.providers ?? undefined).withSessionKindInventory({complete:true,conflicts:conflicts.conflicts});
  const conflictValue = value(await dispatchResolutions(conflict,{conversationId:id}));
  assert.deepEqual(conflictValue,{bindings:[
    {kind:'note',resourceId:'two',status:'core',provider:null},
    {kind,resourceId:'one',status:'conflict',provider:null},
    {kind:'unclaimed',resourceId:'three',status:'missing',provider:null},
  ]});
  const incomplete = complete.withSessionKindInventory({complete:false,conflicts:[]});
  assert.deepEqual(value(await dispatchResolutions(incomplete,{conversationId:id})),{bindings:[
    {kind:'note',resourceId:'two',status:'core',provider:null},
    {kind,resourceId:'one',status:'unknown',provider:null},
    {kind:'unclaimed',resourceId:'three',status:'unknown',provider:null},
  ]});
  assert.deepEqual(value(await dispatch(incomplete,{conversationId:id})),original);
  assert.deepEqual(value(await dispatchResolutions(raw,{conversationId:id})),value(await dispatchResolutions(raw.withSessionKindInventory({complete:false,conflicts:[]}),{conversationId:id})));
});

test('resolution query preserves notFound, malformed input and SQL errors', async t => {
  const store = await fixture(t), id = randomUUID();
  await insert(store,id,[]);
  assert.deepEqual(value(await dispatchResolutions(store,{conversationId:id})),{bindings:[]});
  const missing=await dispatchResolutions(store,{conversationId:randomUUID()});
  assert.equal(missing.ok,false);
  if (!missing.ok && missing.error.kind==='declared') assert.equal(decodeJsonValue(missing.error.bytes),'notFound'); else throw new Error('expected notFound');
  const invalid=await dispatchResolutions(store,{conversationId:'bad'});
  assert.equal(invalid.ok,false);
  if (!invalid.ok && invalid.error.kind==='runtime') assert.equal(invalid.error.failure.code,'CORE_COMMAND_ARGUMENTS_INVALID'); else throw new Error('expected invalid input');
  const guard=await store.connection();try{await guard.raw.exec('drop table agent_conversation_bindings');}finally{await guard.close();}
  const failure=await dispatchResolutions(store,{conversationId:id});assert.equal(failure.ok,false);
  if (!failure.ok && failure.error.kind==='runtime') assert.equal(failure.error.failure.code,'CORE_COMMAND_UNDECLARED_FAILURE'); else throw new Error('expected SQL error');
});

test('actual discovery and declaration failure keep missing providers unknown', async t => {
  const raw=await fixture(t),root=temporary(t),packages=join(root,'packages'), id=randomUUID();
  await mkdir(packages); await insert(raw,id,[{kind:'example.kind',resourceId:'one'}]);
  await writePackage(join(packages,'broken'),'broken',[],{agent:{submissionKinds:[{kind:'example.kind',instructions:'',check:'missing'}]},statements:{},operations:[]});
  await using catalog=new RuntimePluginCatalog(packages);
  const platform={report() {}} as unknown as RuntimePluginPlatform;
  const service=new PluginDataService(catalog);
  const attached=await attachPluginData({catalog,platform,pluginData:service},sources());
  assert.equal(attached.pluginDataSelectionComplete,false);
  assert.deepEqual(attached.sessionKindInventory,{complete:false,conflicts:[]});
  const store=raw.withSessionKindInventory(attached.sessionKindInventory!);
  assert.deepEqual(value(await dispatchResolutions(store,{conversationId:id})),{bindings:[{kind:'example.kind',resourceId:'one',status:'unknown',provider:null}]});
});

test('actual managed startup selection detects an enabled package that can no longer be read', async t => {
  const raw=await fixture(t),root=temporary(t),source=join(root,'source'),managed=join(root,'managed'),id=randomUUID();
  await insert(raw,id,[{kind:'example.kind',resourceId:'one'}]);
  await writePackage(source,'example',[],{statements:{},operations:[]});
  let key:string;
  {await using seed=new RuntimePluginCatalog(null);await seed.attachManagedRoot(managed);
    key=(await seed.installManagedPlugin(source,(await seed.managedPlugins()).revision)).packageKey;
    await seed.setManagedPlugin('example',true,false,(await seed.managedPlugins()).revision);}
  await rm(join(managed,'packages',key,'backend','main.mjs'));
  await using catalog=new RuntimePluginCatalog(null);await catalog.attachManagedRoot(managed);
  assert.equal((await catalog.discoverSelection()).complete,false);
  const platform={report() {}} as unknown as RuntimePluginPlatform;
  const attached=await attachPluginData({catalog,platform,pluginData:new PluginDataService(catalog)},sources());
  assert.equal(attached.pluginDataSelectionComplete,false);
  const store=raw.withSessionKindInventory(attached.sessionKindInventory!);
  assert.deepEqual(value(await dispatchResolutions(store,{conversationId:id})),{bindings:[{kind:'example.kind',resourceId:'one',status:'unknown',provider:null}]});
});

test('bundled root access failure is unknown while an absent optional root is complete', async t => {
  const raw=await fixture(t),root=temporary(t),id=randomUUID(),file=join(root,'not-a-directory');
  await insert(raw,id,[{kind:'example.kind',resourceId:'one'}]);await writeFile(file,'file');
  const previous=process.env[DIRECTORY_VARIABLE];delete process.env[DIRECTORY_VARIABLE];
  t.after(()=>{if(previous===undefined)delete process.env[DIRECTORY_VARIABLE];else process.env[DIRECTORY_VARIABLE]=previous;});
  for (const [resource,expected] of [[file,'unknown'],[join(root,'absent'),'missing']] as const) {
    await using catalog=new RuntimePluginCatalog(null);
    const platform={resourceDirectory:async()=>resource,appDataDirectory:async()=>join(root,expected),report() {}} as unknown as RuntimePluginPlatform;
    await attachBundledPackages({platform,catalog} as RuntimeComposition);
    const attached=await attachPluginData({catalog,platform,pluginData:new PluginDataService(catalog)},sources());
    const store=raw.withSessionKindInventory(attached.sessionKindInventory!);
    assert.deepEqual(value(await dispatchResolutions(store,{conversationId:id})),{bindings:[{kind:'example.kind',resourceId:'one',status:expected,provider:null}]});
  }
});

test('bundled selection remains a startup snapshot and missing enabled entries are incomplete', async t => {
  const raw=await fixture(t),root=temporary(t),bundled=join(root,'bundled'),managed=join(root,'managed'),id=randomUUID();
  await mkdir(bundled);await writePackage(join(bundled,'example'),'example',[],{statements:{},operations:[]});
  await insert(raw,id,[{kind:'example.kind',resourceId:'one'}]);
  {await using catalog=new RuntimePluginCatalog(bundled);await catalog.attachManagedRoot(managed);
    assert.equal((await catalog.discoverSelection()).listing.packages.length,1);
    await catalog.setManagedPlugin('example',false,false,(await catalog.managedPlugins()).revision);
    assert.equal((await catalog.discoverSelection()).listing.packages.length,1,'current run retains its startup selection');}
  {await using disabled=new RuntimePluginCatalog(bundled);await disabled.attachManagedRoot(managed);
    const selection = await disabled.discoverSelection();
    assert.deepEqual(selection.listing.packages, []); assert.equal(selection.complete, true);
    await disabled.setManagedPlugin('example',true,false,(await disabled.managedPlugins()).revision);
    assert.equal((await disabled.discoverSelection()).listing.packages.length,0,'enable takes effect only after restart');}
  await rm(join(bundled,'example'),{recursive:true});
  await using missing=new RuntimePluginCatalog(bundled);await missing.attachManagedRoot(managed);
  assert.equal((await missing.discoverSelection()).complete,false);
  const platform={report() {}} as unknown as RuntimePluginPlatform;
  const attached=await attachPluginData({catalog:missing,platform,pluginData:new PluginDataService(missing)},sources());
  assert.deepEqual(value(await dispatchResolutions(raw.withSessionKindInventory(attached.sessionKindInventory!),{conversationId:id})),
    {bindings:[{kind:'example.kind',resourceId:'one',status:'unknown',provider:null}]});
});

test('actual package declarations preserve competing claims instead of selecting the first', async t => {
  const raw=await fixture(t),root=temporary(t),packages=join(root,'packages'),id=randomUUID();await mkdir(packages);
  await insert(raw,id,[{kind:'example.kind',resourceId:'one'}]);
  for(const name of ['first','second']) await writePackage(join(packages,name),name,[],{
    agent:{submissionKinds:[{kind:'example.kind',instructions:'Synthetic.\n\n',check:'confirm'}]},
    statements:{},operations:[['confirm','read']],capability:'example.scope'});
  await using catalog=new RuntimePluginCatalog(packages);const platform={report() {}} as unknown as RuntimePluginPlatform;
  const attached=await attachPluginData({catalog,platform,pluginData:new PluginDataService(catalog)},sources());
  assert.deepEqual(attached.sessionKindInventory,{complete:true,conflicts:['example.kind']});
  const store=raw.withSessionKinds(attached.sessionKinds).withSessionKindInventory(attached.sessionKindInventory!);
  assert.deepEqual(value(await dispatchResolutions(store,{conversationId:id})),{bindings:[{kind:'example.kind',resourceId:'one',status:'conflict',provider:null}]});
});

test('a refused plugin schema remains a declared provider, never missing', async t => {
  const root=temporary(t),packages=join(root,'packages'),id=randomUUID();await mkdir(packages);
  await writePackage(join(packages,'example'),'example',['this is not SQL'],{
    agent:{submissionKinds:[{kind:'example.kind',instructions:'Synthetic.\n\n',check:'confirm'}]},
    statements:{},operations:[['confirm','read']],capability:'example.scope'});
  await using catalog=new RuntimePluginCatalog(packages);const platform={report() {}} as unknown as RuntimePluginPlatform;
  const service=new PluginDataService(catalog);
  const attached=await attachPluginData({catalog,platform,pluginData:service},sources());
  const runtime=await openNoteProjectionRuntime();
  const store=await AppStore.openWithPaths({dataDirectory:join(root,'data'),agentConfigurationDirectory:join(root,'config')},
    AppStorePorts.withEvents(new RuntimeEvents(()=>{}),{...attached,noteProjectionRuntime:runtime}));
  try {
    const schema=store.pluginSchema('example');assert.equal(schema?.kind,'refused');
    if(schema?.kind!=='refused')throw new Error('expected refused schema');
    service.attach(store);
    await assert.rejects(service.run({packageKey:(await catalog.discover()).packages[0]!.packageKey,capability:'example.scope',operation:'confirm',payload:{}}), error=>error===schema.error);
    await insert(store,id,[{kind:'example.kind',resourceId:'one'}]);
    const result=value(await dispatchResolutions(store,{conversationId:id}));
    assert.deepEqual(result,{bindings:[{kind:'example.kind',resourceId:'one',status:'provider',
      provider:{pluginId:'example',packageKey:(await catalog.discover()).packages[0]!.packageKey}}]});
  } finally {await service.shutdown();await store.sharedAgentConnection().close();runtime.close();}
});
