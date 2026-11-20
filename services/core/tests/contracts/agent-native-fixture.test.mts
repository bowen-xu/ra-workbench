import assert from 'node:assert/strict';
import {test} from 'node:test';
import {NativeFixture} from '../original/agent/model-transport-original/native-fixture.mts';

test('original Agent fixture uses real service/submission storage and releases its actual SQL owner',async t=>{
  const previous=process.env.RA_CORE_TEST_SQL_ADAPTER;process.env.RA_CORE_TEST_SQL_ADAPTER='worker';
  t.after(()=>{if(previous===undefined)delete process.env.RA_CORE_TEST_SQL_ADAPTER;else process.env.RA_CORE_TEST_SQL_ADAPTER=previous;});
  const fixture=await NativeFixture.create(t),database=fixture.app.sharedAgentConnection();
  const record=await fixture.record('synthetic Agent storage input');
  assert.equal(record.conversation_id,fixture.id);
  assert.equal(record.input.text,'synthetic Agent storage input');
  assert.deepEqual(await fixture.store.get(fixture.id,record.request_id),record);
  assert.equal(await database.raw.run(async connection=>connection.open),true);
  await fixture[Symbol.asyncDispose]();
  assert.equal(await database.raw.run(async connection=>connection.open),false);
  await fixture[Symbol.asyncDispose]();
});
