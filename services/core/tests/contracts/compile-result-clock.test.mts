import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {unixNanoseconds} from '../../src/runtime/system-time.mts';
import {resultExpired,RESULT_TTL_SECONDS} from '../../src/agent/compile-result-commands.mts';
test('original wall clock does not expire metadata written in the current millisecond',async t=>{
 const root=await mkdtemp(join(tmpdir(),'compile-result-clock-'));t.after(()=>rm(root,{recursive:true,force:true}));const file=join(root,'metadata.json');
 for(let index=0;index<16;index++){
  await writeFile(file,'{}');const written=(await stat(file,{bigint:true})).mtimeNs,now=unixNanoseconds();
  assert.ok(now>=written);assert.equal(await resultExpired({},file,now),false);
 }
});
test('original future timestamp refusal and exact retention boundary keep nanosecond precision',async t=>{
 const root=await mkdtemp(join(tmpdir(),'compile-result-boundary-'));t.after(()=>rm(root,{recursive:true,force:true}));const file=join(root,'metadata.json');await writeFile(file,'{}');const created=(await stat(file,{bigint:true})).mtimeNs,ttl=RESULT_TTL_SECONDS*1_000_000_000n;
 await assert.rejects(resultExpired({},file,created-1n),error=>error instanceof Error&&error.message==='compile_result_expired');
 assert.equal(await resultExpired({},file,created+ttl-1n),false);assert.equal(await resultExpired({},file,created+ttl),true);
});
