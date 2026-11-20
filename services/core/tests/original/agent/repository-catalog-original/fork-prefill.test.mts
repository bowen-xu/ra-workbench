import {sqlInteger} from '../model-contracts-original/fixture.mts';
import {sqlText} from './fixture.mts';
import type {SqlRow} from '../../../../src/storage/connection.mts';
import {defined} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original fork/tests/compaction/prefill.rs complete estimator and baseline assertions.
import test from 'node:test';import assert from 'node:assert/strict';import {accounting} from '@research-assistant/agent-core/context';import {ModelIdentitySerde} from '@research-assistant/agent-core/protocol';
import {SqlitePrefillEstimator} from '../../../../src/agent/repository/prefill.mts';import {readActive} from '../../../../src/agent/repository/context-windows.mts';import {seedWindows,request,fixed} from './fork-compaction-fixture.mts';
const text=(bytes:Uint8Array)=>new TextDecoder().decode(bytes);
const estimator=(owner:ConstructorParameters<typeof SqlitePrefillEstimator>[0],child:number,model:Parameters<typeof ModelIdentitySerde.encode>[0])=>new SqlitePrefillEstimator(owner,fixed(child),model,new accounting.Utf8JsonTokenEstimator());
test('fork_reestimates_prefill_then_preserves_its_first_observed_input',async()=>{
 const{db,owner,catalog,first,second}=await seedWindows({kind:'text_summary',value:'summary'}),model=structuredClone(first.binding.model),modelJson=text(ModelIdentitySerde.encode(model));
 for(const window of [null,first.window_id,second.window_id])await db.run('insert into agent_prefill_baselines(conversation_id,model_json,window_key,rollback_epoch,baseline_json) values(?1,?2,?3,0,?4)',[fixed(1),modelJson,window??'',text(accounting.PrefillBaselineSerde.encode({window,tokens:90n,observed:true}))]);
 for(const[child,turn]of [[2,10],[3,20],[4,30]]){
  const fork={...request(defined(child)),through_turn_id:fixed(defined(turn))};await catalog.forkLegacyForTests(structuredClone(fork));const copied=await readActive(db,fixed(defined(child))),value=estimator(owner,defined(child),model);await value.prepareAutoCompaction(200n,copied);assert.equal(value.autoCompactionTokens(200n,copied),0n);
  value.observe([],[],{inputTokens:180n,outputTokens:20n},copied);await value.persistAutoCompaction(copied);assert.equal(value.autoCompactionTokens(200n,copied),20n);
  await catalog.forkLegacyForTests(fork);const resumed=estimator(owner,defined(child),model);await resumed.prepareAutoCompaction(280n,copied);assert.equal(resumed.autoCompactionTokens(280n,copied),100n);resumed.observe([],[],{inputTokens:260n,outputTokens:20n},copied);await resumed.persistAutoCompaction(copied);
  const saved=accounting.PrefillBaselineSerde.decode(Buffer.from(sqlText(must((await db.get<SqlRow>('select baseline_json from agent_prefill_baselines where conversation_id=?1 and model_json=?2',[fixed(defined(child)),modelJson]))).baseline_json)));assert.equal(saved.window,copied?.window_id??null);assert.equal(saved.tokens,180n);assert.equal(saved.observed,true);
 }
 assert.equal(sqlInteger(must((await db.get<SqlRow>("select count(*) as n from agent_prefill_baselines where conversation_id=?1 and json_extract(baseline_json,'$.tokens')=90 and json_extract(baseline_json,'$.observed')=1",[fixed(1)]))).n),3n);
});
