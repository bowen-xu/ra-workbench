// Complete original application_update/tests.rs. The synthetic Future body is lazy and retained.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ApplicationUpdate,pausable,safeReason} from '../../../src/application-update.mts';import {WatchValue} from '../../../src/runtime/watch-value.mts';import type {ApplicationUpdatePlatform,OfficialUpdate,OfficialUpdateFuture,OfficialPoll} from '../../../src/application-update/platform.mts';
class Acks{
 private count=0;private readonly waiters:{resolve:()=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>|undefined}[]=[];
 send(){const next=this.waiters.shift();if(next){if(next.timer!==undefined)clearTimeout(next.timer);next.resolve();}else this.count++;}
 receive(timeout?:number):Promise<void>{if(this.count>0){this.count--;return Promise.resolve();}return new Promise<void>((resolve,reject)=>{const waiter={resolve,reject,timer:undefined as ReturnType<typeof setTimeout>|undefined};if(timeout!==undefined)waiter.timer=setTimeout(()=>{const index=this.waiters.indexOf(waiter);if(index>=0)this.waiters.splice(index,1);reject(new Error('ack timeout'));},timeout);this.waiters.push(waiter);});}
}
// The original async-move loop lowered to Future::poll: its start and byte
// counters advance only when the unique production pausable polls this object.
class ChunkFuture implements OfficialUpdateFuture<number>{
 readonly counters=new Int32Array(new SharedArrayBuffer(8));readonly ack=new Acks();private readonly chunks:number[]=[];private wake:(()=>void)|null=null;private closed=false;private started=false;
 send(chunk:number){this.chunks.push(chunk);this.wake?.();}close(){this.closed=true;this.wake?.();}
 poll(wake:()=>void):OfficialPoll<number>{this.wake=wake;if(!this.started){this.started=true;Atomics.add(this.counters,0,1);}for(;;){const chunk=this.chunks.shift();if(chunk===undefined)break;Atomics.add(this.counters,1,chunk);this.ack.send();}return this.closed?{kind:'ready',value:Atomics.load(this.counters,1)}:{kind:'pending'};}
}
test('pause_preserves_the_same_future_and_accumulated_download',async()=>{const download=new ChunkFuture(),control=new WatchValue(true),task=pausable(download,control);download.send(5);await assert.rejects(download.ack.receive(20),/ack timeout/);assert.equal(Atomics.load(download.counters,0),0);control.sendReplace(false);await download.ack.receive();assert.equal(Atomics.load(download.counters,1),5);control.sendReplace(true);download.send(7);await assert.rejects(download.ack.receive(20),/ack timeout/);assert.equal(Atomics.load(download.counters,1),5);control.sendReplace(false);await download.ack.receive();download.close();assert.equal(await task,12);assert.equal(Atomics.load(download.counters,0),1);});
test('paused_download_does_not_turn_a_verification_failure_into_success',async()=>{const control=new WatchValue(true),download:OfficialUpdateFuture<{ok:false;error:string}>={poll:()=>({kind:'ready',value:{ok:false,error:'invalid signature'}})},task=pausable(download,control);control.sendReplace(false);assert.deepEqual(await task,{ok:false,error:'invalid signature'});});
test('diagnostics_keep_status_and_signature_clues_without_server_secrets',()=>{assert.ok(safeReason({kind:'Network',message:'Download request failed with status: 403 Forbidden'}).includes('403'));assert.ok(safeReason({kind:'SignatureUtf8',message:'private signature bytes'}).includes('签名'));assert.ok(!safeReason({kind:'Network',message:'https://example.test/?token=private'}).includes('private'));});

function updatePlatform(update: OfficialUpdate | null, check: ApplicationUpdatePlatform['check'] = async () => ({ok: true, value: update})) {
  const events: unknown[] = [], state = {restarted: false};
  const platform: ApplicationUpdatePlatform = {
    check,
    emit: (_event, status) => {events.push(status);},
    restart: () => {state.restarted = true; throw new Error('UPDATE_RESTART_REQUESTED');},
  };
  return {platform, events, state};
}

test('application_update_contract_retains_verified_bytes_until_install_and_requests_restart', async () => {
  const bytes = new Uint8Array([1, 2, 3]); let installed: Uint8Array | undefined;
  const update: OfficialUpdate = {
    version: '1.2.3',
    download: () => ({poll: () => ({kind: 'ready', value: {ok: true, value: bytes}})}),
    install: async value => {installed = value; return {joined: true, result: {ok: true, value: undefined}};},
  };
  const {platform, events, state} = updatePlatform(update), application = new ApplicationUpdate();
  assert.equal((await application.check(platform)).phase, 'available');
  const downloaded = await application.download(platform);
  assert.equal(downloaded.phase, 'downloaded'); assert.equal(downloaded.readyToInstall, true);
  await assert.rejects(application.install(platform), /UPDATE_RESTART_REQUESTED/);
  assert.deepEqual(installed, bytes); assert.equal(state.restarted, true);
  assert.ok(events.some(value => typeof value === 'object' && value !== null && 'phase' in value && value.phase === 'installing'));
});

test('application_update_contract_reports_signature_failure_without_installing', async () => {
  let installCalled = false;
  const update: OfficialUpdate = {
    version: '1.2.3',
    download: () => ({poll: () => ({kind: 'ready', value: {ok: false, error: {kind: 'Minisign'}}})}),
    install: async () => {installCalled = true; return {joined: true, result: {ok: true, value: undefined}};},
  };
  const {platform} = updatePlatform(update), application = new ApplicationUpdate();
  await application.check(platform); const status = await application.download(platform);
  assert.equal(status.phase, 'failed'); assert.match(status.message, /签名校验失败/u); assert.equal(installCalled, false);
});

test('application_update_contract_preserves_worker_join_failure', async () => {
  const update: OfficialUpdate = {
    version: '1.2.3',
    download: () => ({poll: () => ({kind: 'ready', value: {ok: true, value: new Uint8Array([7])}})}),
    install: async () => ({joined: false}),
  };
  const {platform} = updatePlatform(update), application = new ApplicationUpdate();
  await application.check(platform); await application.download(platform);
  const status = await application.install(platform);
  assert.equal(status.phase, 'failed'); assert.match(status.message, /工作线程未完成/u);
});

test('application_update_contract_converts_install_transport_throw_into_retryable_failure', async () => {
  let attempts = 0; let installed: Uint8Array | undefined;
  const update: OfficialUpdate = {
    version: '1.2.3',
    download: () => ({poll: () => ({kind: 'ready', value: {ok: true, value: new Uint8Array([8])}})}),
    install: async bytes => {attempts++; if (attempts === 1) throw new Error('host transport closed'); installed = bytes; return {joined: true, result: {ok: true, value: undefined}};},
  };
  const {platform, state} = updatePlatform(update), application = new ApplicationUpdate();
  await application.check(platform); await application.download(platform);
  const status = await application.install(platform);
  assert.equal(status.phase, 'failed'); assert.match(status.message, /安装工作线程未能返回结果/u);
  await assert.rejects(application.install(platform), /UPDATE_RESTART_REQUESTED/u);
  assert.equal(attempts, 2); assert.deepEqual(installed, new Uint8Array([8])); assert.equal(state.restarted, true);
});
