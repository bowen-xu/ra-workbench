// Complete original application_update/tests.rs. The synthetic Future body is lazy and retained.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {pausable,safeReason} from '../../../src/application-update.mts';import {WatchValue} from '../../../src/runtime/watch-value.mts';import type {OfficialUpdateFuture,OfficialPoll} from '../../../src/application-update/platform.mts';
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
