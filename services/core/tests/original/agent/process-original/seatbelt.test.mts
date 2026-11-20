// Original process/seatbelt/tests.rs four complete Darwin sandbox tests and helpers.
import test from 'node:test';import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,symlinkSync,existsSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';import {randomUUID} from 'node:crypto';import {createServer} from 'node:net';import {setTimeout as sleep} from 'node:timers/promises';
import {prepareOfflineSandbox,SupervisedProcess,ProcessError,StopReason,type ProcessSpec,type ProcessOutcome,type OfflineSandboxPaths} from '../../../../src/agent/process.mts';
import {WorkspaceStore,LeaseError} from '../../../../src/agent/workspace.mts';
import type {WorkspaceManifest} from '@research-assistant/agent-core/workspace';
import {temporary,spec,darwin,timeout,bytes} from './fixture.mts';
const paths=(root:string):OfflineSandboxPaths=>({work:join(root,'work'),readOnly:[join(root,'read-only')],protected:[join(root,'protected')],allowSystemMetadata:false});
function fixture(t:Parameters<typeof temporary>[0]):string {
  const root=temporary(t);for(const name of ['work','read-only','protected','outside'])mkdirSync(join(root,name));
  writeFileSync(join(root,'read-only/input'),'allowed');writeFileSync(join(root,'protected/input'),'fixture-private');writeFileSync(join(root,'outside/input'),'fixture-outside');return realpathSync(root);
}
async function run(command:ProcessSpec):Promise<ProcessOutcome> {
  const [owner,input]=SupervisedProcess.spawn(command,{retainedBytes:8192,executionTimeout:10000,drainTimeout:2000});input.close();
  const outcome=await owner.finish(new Promise<void>(()=>{}));assert.ok(outcome.drained);assert.equal(outcome.reason,StopReason.Completed);assert.equal(outcome.error,null);return outcome;
}
test('permits_work_and_read_grant_but_denies_originals_and_symlink_escape',{skip:!darwin},async t=>{
  const root=fixture(t);symlinkSync(join(root,'protected/input'),join(root,'work/private-link'));symlinkSync(join(root,'outside'),join(root,'work/outside-link'));
  const command=spec(join(root,'work'),`
set -eu
/bin/cat "$1/input" > result
test "$(/bin/cat result)" = allowed
/bin/cp /usr/bin/true ./local-tool
./local-tool
if /bin/cat "$2/input" > /dev/null 2>/dev/null; then exit 21; fi
if /bin/cat "$3/input" > /dev/null 2>/dev/null; then exit 22; fi
if /bin/cat private-link > /dev/null 2>/dev/null; then exit 23; fi
if /bin/sh -c 'echo changed > "$1/input"' sh "$1" 2>/dev/null; then exit 24; fi
if /bin/sh -c 'echo escaped > outside-link/new' 2>/dev/null; then exit 25; fi
printf done
`,'sandbox-test');
  command.arguments=[...command.arguments,join(root,'read-only'),join(root,'protected'),join(root,'outside')];
  const outcome=await run(await prepareOfflineSandbox(command,paths(root)));assert.equal(outcome.exit?.code,0,`stderr: ${outcome.stderr}`);
  assert.deepEqual(readFileSync(join(root,'work/result')),Buffer.from('allowed'));assert.deepEqual(readFileSync(join(root,'read-only/input')),Buffer.from('allowed'));
  assert.ok(!existsSync(join(root,'outside/new')));
});
test('blocks_loopback_network_without_an_unsandboxed_fallback',{skip:!darwin},async t=>{
  const root=fixture(t),listener=createServer();let accepted=false;listener.on('connection',socket=>{accepted=true;socket.destroy();});
  await new Promise<void>((resolve,reject)=>{listener.once('error',reject);listener.listen(0,'127.0.0.1',resolve);});
  try {const address=listener.address();assert.ok(address&&typeof address!=='string');
    const command=spec(join(root,'work'),`exec /usr/bin/curl --noproxy '*' --connect-timeout 1 --max-time 2 "$1"`,'sandbox-test');
    command.arguments=[...command.arguments,`http://127.0.0.1:${address.port}/`];const outcome=await run(await prepareOfflineSandbox(command,paths(root)));
    assert.notEqual(outcome.exit?.code,0);assert.ok(!accepted,'original nonblocking listener.accept must remain WouldBlock');
    const stderr=Buffer.concat([bytes(outcome.stderr.head),bytes(outcome.stderr.tail)]);assert.ok(stderr.toString().includes('curl:'),stderr.toString());
  }finally{await new Promise<void>((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));}
});
test('rejects_overbroad_roots_injected_environment_and_mismatched_cwd',{skip:!darwin},async t=>{
  const root=fixture(t),grants=paths(root);grants.readOnly=[...grants.readOnly,root];
  const invalid=(error:unknown)=>error instanceof ProcessError&&error.kind==='Invalid';
  await assert.rejects(()=>prepareOfflineSandbox(spec(join(root,'work'),'true','sandbox-test'),grants),invalid);
  const command=spec(join(root,'work'),'true','sandbox-test');command.environment=new Map([['DYLD_INSERT_LIBRARIES','fixture-only']]);
  await assert.rejects(()=>prepareOfflineSandbox(command,paths(root)),invalid);await assert.rejects(()=>prepareOfflineSandbox(spec(root,'true','sandbox-test'),paths(root)),invalid);
  symlinkSync(join(root,'protected'),join(root,'alias'));const alias=paths(root);alias.protected=[join(root,'alias/not-yet-created')];
  await assert.rejects(()=>prepareOfflineSandbox(spec(join(root,'work'),'true','sandbox-test'),alias),invalid);
});
test('sandboxed_changes_are_collected_from_the_owned_workspace_lease',{skip:!darwin},async t=>{
  const root=fixture(t);await using store=await WorkspaceStore.open(root,()=>{});
  const manifest:WorkspaceManifest={schema_version:1,files:[],identity:{lease_id:randomUUID(),conversation_id:randomUUID(),turn_id:randomUUID(),environment_id:'sandbox-fixture'}};
  await using lease=await store.create(manifest,[]);const work=await lease.workingDirectory(),base=join(dirname(work),'base');
  const outcome=await run(await prepareOfflineSandbox(spec(work,"printf 'candidate' > candidate.tex",'sandbox-test'),
    {work,readOnly:[],protected:[base,join(root,'protected')],allowSystemMetadata:false}));assert.equal(outcome.exit?.code,0);
  const changes=await lease.changes();assert.equal(changes.length,1);assert.equal(changes[0]!.path,'candidate.tex');assert.equal(changes[0]!.kind,'added');await lease[Symbol.asyncDispose]();
  await timeout(3000,(async()=>{for(;;){try{await store.discard(manifest.identity);return;}catch(error){if(error instanceof LeaseError&&error.code==='Busy'){await sleep(10);continue;}throw new Error(`workspace cleanup failed: ${error}`);}}})());
});
