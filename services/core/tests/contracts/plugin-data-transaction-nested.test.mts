import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test} from 'node:test';
import {createDefaultParticipantRegistry, ParticipantError} from '../../src/plugin-data/participants/index.mts';
import {fixture, sdk, start, writePackage, type Statement} from './plugin-data-fixture.mts';

const provider = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({async lookup({payload,callParticipant}) {
  try {return await callParticipant('fixture.transaction','inspect',payload);}
  catch(e) {return {swallowed:e.code};}
}}, {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`;
const caller = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind:'text',value});
await serveBackend({async invoke({payload,write,callParticipant}) {
  await write('insert',[text('before')]);
  try {await callParticipant('core.plugin-operations','invokeRead',{capability:'sample.provider',operation:'lookup',payload});}
  catch(e) {}
  await write('insert',[text('after')]); return {ok:true};
}}, {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`;
const statements = {insert:['write','insert into sample_notes__main(id) values(?1)',[['text',false]],[]]} as const satisfies Readonly<Record<string, Statement>>;

for (const route of ['nested','scope'] as const) for (const behavior of ['return','throw'] as const) {
  test(`lost transaction in ${route} read ${behavior} fences the owner and prevents continuation`, async t => {
    const f = await fixture(t);
    await writePackage(join(f.packages,'caller'),'sample-notes',['create table sample_notes__main(id text primary key);'],
      {backend:caller,statements,operations:[['invoke','write']],participants:['core.plugin-operations']});
    await writePackage(join(f.packages,'provider'),'sample-provider',[],
      {backend:provider,statements:{},operations:[['lookup','read']],capability:'sample.provider',participants:['fixture.transaction']});
    let endTransaction = true;
    const participants = createDefaultParticipantRegistry();
    participants.register('fixture.transaction',{inspect:{access:'read',async handle(context) {
      if (endTransaction) {await context.db.exec('rollback'); if (behavior === 'throw') throw new ParticipantError('fixture_failure','synthetic');}
      return {ok:true};
    }}});
    let app = await start(t,f,5000,{participants});
    const failure = {code:'plugin_data_storage_error',outcome:'unknown',details:{phase:'transaction'}};
    if (route === 'nested') await assert.rejects(app.run('invoke',{},'request-nested'),failure);
    else {
      const packageKey = app.packages.find(item => (item.manifest as {id:string}).id === 'sample-provider')!.packageKey;
      await assert.rejects(app.service.withReadScope({packageKey,capability:'sample.provider',operation:'lookup'},async scope => {
        await scope.db.exec('begin immediate'); await scope.readIn({});
        await scope.db.run("insert into sample_notes__main(id) values('unexpected')");
      }),failure);
    }
    await assert.rejects(app.store.query(db => db.all('select id from sample_notes__main')),{code:'DATA_RUNTIME_ADMISSION'});
    await assert.rejects(app.close(),{code:'DATA_RUNTIME_ADMISSION'});
    endTransaction = false; app = await start(t,f,5000,{participants});
    const cold = await app.store.query(async db => ({rows:await db.all('select id from sample_notes__main'),
      receipts:await db.all("select request_id from plugin_operation_receipts where request_id='request-nested'")}));
    assert.deepEqual(cold,{rows:[],receipts:[]});
    if (route === 'nested') {
      assert.deepEqual(await app.run('invoke',{},'request-nested'),{ok:true});
      assert.deepEqual(await app.store.query(db => db.all('select id from sample_notes__main order by id')),[{id:'after'},{id:'before'}]);
    }
  });
}
