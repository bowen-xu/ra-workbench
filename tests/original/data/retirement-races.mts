/** Original native-thread races, including UDF commit fences and actual joins. */
import assert from'node:assert/strict';import{test}from'node:test';import{randomUUID}from'node:crypto';
import{CatalogError}from'@research-assistant/agent-core/conversation';import{SqlImmediateFailure}from'../../../services/core/src/data-interface/sql-immediate/types.mts';
import{CompactionFixture,compactState}from'../../integration/data-migration-original-compaction-fixture.mts';
import{benchmarkSnapshot}from'../../integration/data-migration-original-deletion-fixture.mts';
import{threads,SqlPause,startCommand,itemCount,cancellation,unwrap,received}from'./retirement-races-fixture.mts';

test('start_commit_holds_the_original_fence_until_cancel_can_observe_the_admitted_turn',async()=>{
 const f=await CompactionFixture.create(),prepare=await f.intent(randomUUID(),null),state=await f.prepare(prepare),intent=await cancellation(f,prepare),before=await f.q(),command=startCommand(f,state);
 using pause=await SqlPause.install(f,'Start');const starting=await threads.spawnWrite(f.db,command,{mode:'immediate'});await pause.entered();
 const canceling=await threads.spawnCancel(f.db,intent);await canceling.entered(5_000);assert.equal((await canceling.receive(100)).kind,'timeout');
 pause.resume();const started=unwrap(await starting.join());assert.ok(started.materialized);
 const canceled=received(await canceling.receive(10_000));assert.equal(canceled.ok,false);if(canceled.ok)throw new Error('expected cancel conflict');assert.ok(canceled.error instanceof SqlImmediateFailure);assert.equal(canceled.error.kind,'Domain');assert.ok(canceled.error.reason instanceof CatalogError);assert.equal(canceled.error.reason.code,'Conflict');await canceling.join();
 assert.ok((await f.q()).equals(before));assert.equal(await itemCount(f),1n);assert.equal((await f.db.queuePreviewCancelStatus(intent)).kind,'notFound');
 const read=compactState(await f.read(prepare.requestId));assert.equal(read.current,true);assert.equal(read.retirement,null);await f.close();
});
test('cancellation_commit_holds_the_original_fence_and_rejects_the_late_start_before_log_acceptance',async()=>{
 const f=await CompactionFixture.create(),prepare=await f.intent(randomUUID(),null),state=await f.prepare(prepare),intent=await cancellation(f,prepare),before=await f.q(),accepted=(await benchmarkSnapshot(f.db)).accepted.position,command=startCommand(f,state);
 using pause=await SqlPause.install(f,'Cancel');const canceling=await threads.spawnCancel(f.db,intent);await pause.entered();
 const starting=await threads.spawnWrite(f.db,command,{mode:'immediate'});await starting.entered(5_000);assert.equal((await starting.receive(100)).kind,'timeout');
 pause.resume();const[released,proof]=unwrap(await canceling.join());assert.equal(proof.operationId,intent.requestId);
 const started=received(await starting.receive(10_000));assert.equal(started.ok,false);await starting.join();
 assert.equal((await benchmarkSnapshot(f.db)).accepted.position,accepted);assert.equal(await itemCount(f),0n);assert.deepEqual(released.inputs(),before.inputs());assert.equal(released.paused(),true);assert.equal(released.preparing(),null);
 assert.equal((await f.db.queuePreviewCancelStatus(intent)).kind,'committed');const read=compactState(await f.read(prepare.requestId));assert.equal(read.current,false);assert.notEqual(read.retirement,null);await f.close();
});
