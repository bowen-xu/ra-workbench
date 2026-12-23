import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CommandContext} from '../../src/app/command-context.mts';
import {dispatchExtensionCommand} from '../../src/app/extension-commands.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {code, fixture, sdk, start, writePackage, type Statement} from './plugin-data-fixture.mts';

const backend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind:'text',value});
await serveBackend({
  async start({payload,write}) {
    await write('insert', [text(payload.workId),text(payload.requestId),text(payload.fingerprint)]);
    return {kind:'done',value:{workId:payload.workId}};
  },
  async advance() {throw new Error('unexpected advance');},
  async inspect({payload,read}) {
    const rows = await read(payload.workId ? 'by_work' : 'by_request', [text(payload.workId ?? payload.requestId)]);
    if (!rows.length) return {status:'missing'};
    const [workId,,fingerprint] = rows[0].map(column => column.value);
    return {status:'succeeded',workId,fingerprint,value:{workId}};
  },
}, {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`;
const statements = {
  insert:['write','insert into sample_notes__work(work_id,request_id,fingerprint) values(?1,?2,?3)',[['text',false],['text',false],['text',false]],[]],
  by_work:['read','select work_id,request_id,fingerprint from sample_notes__work where work_id=?1',[['text',false]],[['text',false],['text',false],['text',false]]],
  by_request:['read','select work_id,request_id,fingerprint from sample_notes__work where request_id=?1 order by rowid desc limit 1',[['text',false]],[['text',false],['text',false],['text',false]]],
} as const satisfies Readonly<Record<string, Statement>>;

test('real plugin stages require the declared capability and cannot be called as normal operations', async t => {
  const f = await fixture(t), directory = join(f.packages,'background');
  await writePackage(directory,'sample-notes',[
    'create table sample_notes__work(work_id text primary key,request_id text not null,fingerprint text not null);',
  ], {backend, statements, operations:[['start','write'],['advance','write'],['inspect','read']],participants:['core.http']});
  const manifestPath = join(directory,'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath,'utf8')) as {backend:{protocolVersion:number};consumes:{required:unknown[]};data:{backgroundWork?:unknown[];operations:{name:string;encoding?:string}[]}};
  manifest.data.backgroundWork = [{name:'fetch',capability:'sample.storage',start:'start',advance:'advance',inspect:'inspect'}];
  await writeFile(manifestPath,JSON.stringify(manifest));
  const assertInvalid = async () => {
    const catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog);
    try {
      const listing = await catalog.discover();
      await assert.rejects(service.declaration(listing.packages[0]!.packageKey), {code:'plugin_data_declaration_invalid'});
    } finally {await service.shutdown(); await catalog[Symbol.asyncDispose]();}
  };
  await assertInvalid();
  manifest.consumes.required.push({id:'core.plugin-background-work',version:1,provider:'core'});
  manifest.backend.protocolVersion = 2;
  manifest.data.operations.find(item => item.name === 'start')!.encoding = 'exact-json';
  await writeFile(manifestPath,JSON.stringify(manifest));
  await assertInvalid();
  delete manifest.data.operations.find(item => item.name === 'start')!.encoding;
  manifest.backend.protocolVersion = 1;
  await writeFile(manifestPath,JSON.stringify(manifest));
  await writePackage(join(f.packages,'reader'),'sample-reader',[], {capability:'sample.reader',statements:{},
    operations:[['probe','read'],['invoke','read']],participants:['core.plugin-operations'],backend:`#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async probe({callParticipant}) {return callParticipant('core.plugin-operations','probeRead',{capability:'sample.storage',operation:'inspect'});},
  async invoke({callParticipant}) {return callParticipant('core.plugin-operations','invokeRead',{capability:'sample.storage',operation:'inspect',payload:{}});},
}, {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`});
  const app = await start(t,f), packageKey = app.packages.find(item => (item.manifest as {id:string}).id === 'sample-notes')!.packageKey;
  await assert.rejects(app.run('start',{},'direct'),code('plugin_operation_unavailable','notStarted'));
  await assert.rejects(app.run('inspect'),code('plugin_operation_unavailable','notStarted'));
  await assert.rejects(app.service.withReadScope({packageKey,capability:'sample.storage',operation:'inspect'},async () => null),code('plugin_operation_unavailable','notStarted'));
  assert.deepEqual(await app.run('probe',{},undefined,'sample-reader','sample.reader'),{available:false});
  await assert.rejects(app.run('invoke',{},undefined,'sample-reader','sample.reader'),code('capability_unavailable'));
  const context = {application:{state:() => app.service}} as unknown as CommandContext;
  const wire = (command:string, payload:JsonValue) => dispatchExtensionCommand(context,'test',command,encodeJsonValue(payload));
  const rejected = async (command:string, payload:JsonValue, expected:string) => {
    const reply = await wire(command,payload); assert.equal(reply.ok,false);
    if (reply.ok || reply.error.kind !== 'declared') throw new Error('expected declared failure');
    const error = decodeJsonValue(reply.error.bytes); assert.ok(isJsonObject(error)); assert.equal(error.code,expected);
  };
  assert.equal((await wire('open_plugin_background_work',{packageKey,instanceId:'first-instance'})).ok,true);
  const request = {packageKey,instanceId:'first-instance',capability:'sample.storage',name:'fetch',requestId:'first',input:{}};
  const ticket = await app.service.backgroundWork.start(request);
  assert.deepEqual(await app.service.backgroundWork.wait(ticket),{workId:ticket.workId});
  assert.equal((await app.service.backgroundWork.start(request)).workId,ticket.workId);
  assert.equal((await wire('close_plugin_background_work',{packageKey,instanceId:'first-instance'})).ok,true);
  assert.equal((await wire('open_plugin_background_work',{packageKey,instanceId:'second-instance'})).ok,true);
  await rejected('open_plugin_background_work',{packageKey,instanceId:'first-instance'},'plugin_background_instance_stale');
  await rejected('close_plugin_background_work',{packageKey,instanceId:'first-instance'},'plugin_background_instance_stale');
  await rejected('start_plugin_background_work',{...request},'plugin_data_stopping');
  await rejected('start_plugin_background_work',{packageKey,capability:'sample.storage',name:'fetch',requestId:'old',input:{}},'plugin_background_work_invalid');
  // Webview-scoped reload: closing the owning webviewLifetime lets a replacement webview reopen without close_plugin_background_work.
  assert.equal((await wire('close_plugin_background_work',{packageKey,instanceId:'second-instance'})).ok,true);
  const firstWebview = new AbortController(), secondWebview = new AbortController();
  const scopedWire = (lifetime: AbortSignal, command: string, payload: JsonValue) =>
    dispatchExtensionCommand({application:{state:() => app.service}, webviewLifetime: lifetime} as unknown as CommandContext, 'test', command, encodeJsonValue(payload));
  assert.equal((await scopedWire(firstWebview.signal,'open_plugin_background_work',{packageKey,instanceId:'scoped-one'})).ok,true);
  firstWebview.abort();
  assert.equal((await scopedWire(secondWebview.signal,'open_plugin_background_work',{packageKey,instanceId:'scoped-two'})).ok,true);
  await app.close();
  const reopened = await start(t,f);
  const again = {...request,instanceId:'second-instance',packageKey:reopened.packages.find(item => (item.manifest as {id:string}).id === 'sample-notes')!.packageKey};
  reopened.service.backgroundWork.openPackage(again.packageKey,again.instanceId);
  assert.equal((await reopened.service.backgroundWork.start(again)).workId,ticket.workId);
  assert.deepEqual(await reopened.service.backgroundWork.wait({...ticket,packageKey:again.packageKey}),{workId:ticket.workId});
});
