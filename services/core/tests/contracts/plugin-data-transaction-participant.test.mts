import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {PluginParticipantRegistry, ParticipantError} from '../../src/plugin-data/participants/index.mts';
import {fixture, sdk, writePackage} from './plugin-data-fixture.mts';

const backend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind:'text',value});
await serveBackend({async exercise({write,callParticipant}) {
  await write('insert',[text('before')]);
  let caught = 'none';
  try {await callParticipant('fixture.transaction','exercise',{});} catch (error) {caught = error.code ?? 'unknown';}
  await write('insert',[text('after')]);
  return {caught};
}}, {input:process.stdin,write:bytes => process.stdout.write(bytes)});
`;

async function setup(t: TestContext, mode: 'return' | 'throw' | 'ordinary') {
  const f = await fixture(t), participants = new PluginParticipantRegistry();
  let state = mode, calls = 0;
  participants.register('fixture.transaction', {exercise:{access:'write', async handle({db}) {
    calls++;
    if (state !== 'ordinary') await db.exec('ROLLBACK');
    if (state === 'throw' || state === 'ordinary') throw new ParticipantError('fixture_expected','synthetic participant failure');
    return {ok:true};
  }}});
  await writePackage(join(f.packages,'participant'),'sample-notes',[
    'create table sample_notes__items(value text not null);',
  ], {backend, statements:{insert:['write','insert into sample_notes__items(value) values (?1)',[['text',false]],[]]},
    operations:[['exercise','write']],participants:['fixture.transaction']});
  const open = async () => {
    const runtime = await openNoteProjectionRuntime(), catalog = new RuntimePluginCatalog(f.packages);
    const service = new PluginDataService(catalog,{participants}), listing = await catalog.discover();
    const declaration = await service.declaration(listing.packages[0]!.packageKey);
    assert.ok(declaration);
    const store = await AppStore.openWithPaths({dataDirectory:f.data,agentConfigurationDirectory:join(f.root,'configuration')},
      AppStorePorts.withEvents(new RuntimeEvents(() => {}),{...sources(),noteProjectionRuntime:runtime,pluginData:[declaration]}));
    service.attach(store);
    let closed = false;
    const close = async () => {
      if (closed) return; closed = true;
      const failures: unknown[] = [];
      try {await service.shutdown();} catch (cause) {failures.push(cause);}
      try {await store.sharedAgentConnection().close();} catch (cause) {failures.push(cause);}
      try {await catalog[Symbol.asyncDispose]();} catch (cause) {failures.push(cause);}
      runtime.close();
      return failures;
    };
    f.closers.push(async () => {await close();});
    const run = () => service.run({packageKey:listing.packages[0]!.packageKey,capability:'sample.storage',operation:'exercise',requestId:'same-request',payload:{}});
    const snapshot = () => store.query(async db => ({items:await db.all('select value from sample_notes__items order by rowid'),
      receipts:await db.all("select request_id from plugin_operation_receipts where plugin_id='sample-notes' and request_id='same-request'")}));
    return {store,run,snapshot,close};
  };
  return {open, recover() {state = 'ordinary';}, calls:() => calls};
}

for (const mode of ['return','throw'] as const) test(`participant rollback followed by ${mode} ends the exchange without a receipt`, async t => {
  const f = await setup(t,mode), first = await f.open();
  await assert.rejects(first.run(), (cause: unknown) => {
    assert.ok(cause instanceof Error);
    assert.equal(Reflect.get(cause,'code'),'plugin_data_storage_error');
    assert.equal(Reflect.get(cause,'outcome'),'unknown');
    assert.equal(Reflect.get(Reflect.get(cause,'details'),'phase'),'transaction');
    return true;
  });
  assert.equal(f.calls(),1);
  await assert.rejects(first.snapshot(), /data_recovery_required/u);
  const failures = await first.close();
  assert.ok(failures?.some(cause => String(cause).includes('data_recovery_required')));

  f.recover();
  const reopened = await f.open();
  assert.deepEqual(await reopened.snapshot(),{items:[],receipts:[]});
  assert.deepEqual(await reopened.run(),{caught:'fixture_expected'});
  assert.deepEqual(await reopened.snapshot(),{items:[{value:'before'},{value:'after'}],receipts:[{request_id:'same-request'}]});
  assert.equal(f.calls(),2,'same request must execute after cold reopen, not replay a false receipt');
});

test('ordinary ParticipantError is recoverable while its transaction remains active', async t => {
  const f = await setup(t,'ordinary'), app = await f.open();
  assert.deepEqual(await app.run(),{caught:'fixture_expected'});
  assert.deepEqual(await app.run(),{caught:'fixture_expected'});
  assert.deepEqual(await app.snapshot(),{items:[{value:'before'},{value:'after'}],receipts:[{request_id:'same-request'}]});
  assert.equal(f.calls(),1,'a confirmed receipt must replay without executing the participant again');
});
