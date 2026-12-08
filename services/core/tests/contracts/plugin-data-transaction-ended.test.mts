import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test} from 'node:test';
import {fixture, sdk, start, writePackage, type Statement} from './plugin-data-fixture.mts';

const backend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind:'text',value});
await serveBackend({async attempt({payload,read,write}) {
  const mode=payload.mode; await write('insert',[text(mode+'-before')]); let caught=null;
  try {if(mode==='denied') await read('core_secret'); else await write('insert',[text(mode)]);}
  catch(e) {caught={code:e.code,details:e.details??null};}
  await write('insert',[text(mode+'-after')]);
  return {caught};
}}, {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`;
const statements = {
  insert:['write','insert into sample_notes__main(id) values(?1)',[['text',false]],[]],
  core_secret:['read','select title from note_pages',[],[['text',false]]],
} as const satisfies Readonly<Record<string, Statement>>;
const migration = `create table sample_notes__main(id text primary key);
create table sample_notes__audit(id text primary key);
create trigger sample_notes__fail before insert on sample_notes__main when new.id='fail' begin insert into sample_notes__audit values('fail-effect'); select raise(fail,'synthetic fail'); end;
create trigger sample_notes__abort before insert on sample_notes__main when new.id='abort' begin insert into sample_notes__audit values('abort-effect'); select raise(abort,'synthetic abort'); end;
create trigger sample_notes__rollback before insert on sample_notes__main when new.id='rollback' begin insert into sample_notes__audit values('rollback-effect'); select raise(rollback,'synthetic rollback'); end;`;

test('auto-ended SQLite transactions fence plugin work before further SQL or a receipt', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages,'package'),'sample-notes',[migration],{backend,statements,operations:[['attempt','write']]});
  let app = await start(t,f);
  for (const mode of ['fail','abort','denied'] as const) {
    const value = await app.run('attempt',{mode},`request-${mode}`) as {caught:{code:string;details:{sqliteExtendedCode:number}}};
    assert.equal(value.caught.code,mode === 'denied' ? 'plugin_data_denied' : 'plugin_data_sql_failed');
    assert.equal(value.caught.details.sqliteExtendedCode,mode === 'denied' ? 23 : 1811);
  }
  const before = await app.store.query(async db => ({main:await db.all('select id from sample_notes__main order by id'),
    audit:await db.all('select id from sample_notes__audit order by id')}));
  assert.deepEqual(before.audit,[{id:'fail-effect'}]);
  assert.deepEqual(before.main.map(row => row.id),['abort-after','abort-before','denied-after','denied-before','fail-after','fail-before']);

  await assert.rejects(app.run('attempt',{mode:'rollback'},'request-rollback'),{code:'plugin_data_storage_error',outcome:'unknown',details:{phase:'transaction'}});
  await assert.rejects(app.store.query(db => db.all('select id from sample_notes__main')),{code:'DATA_RUNTIME_ADMISSION'});
  await assert.rejects(app.close(),{code:'DATA_RUNTIME_ADMISSION'});
  app = await start(t,f);
  const cold = await app.store.query(async db => ({main:await db.all('select id from sample_notes__main order by id'),
    audit:await db.all('select id from sample_notes__audit order by id'),
    receipts:await db.all("select request_id from plugin_operation_receipts where request_id='request-rollback'")}));
  assert.deepEqual(cold.main,before.main); assert.deepEqual(cold.audit,before.audit); assert.deepEqual(cold.receipts,[]);
  await app.core('drop trigger sample_notes__rollback');
  const retry = await app.run('attempt',{mode:'rollback'},'request-rollback') as {caught:null};
  assert.equal(retry.caught,null);
  const rows = await app.store.query(db => db.all("select id from sample_notes__main where id like 'rollback%' order by id"));
  assert.deepEqual(rows,[{id:'rollback'},{id:'rollback-after'},{id:'rollback-before'}]);
});
