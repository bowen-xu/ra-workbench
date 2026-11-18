import {test} from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {fixture,path,read,patch,decision,review,withDb,scalar,type Fixture} from './fixture.mts';
import * as requests from '../../../../src/agent/text-tools/decision-requests.mts';import {DecisionSerde} from '../../../../src/agent/text-tools/decisions.mts';
async function proposed(t:Parameters<typeof fixture>[0]):Promise<Fixture>{const f=await fixture(t,true),p=path(f.page);await read(f,p);await f.tools.apply('proposal',patch(p,'old','new'));return f;}
test('decision_receipts_and_definitive_failures_do_not_reexecute',async t=>{
 let f=await proposed(t),shown=await review(f),request=decision(f,shown,'accept');const first=await requests.run(f.tools.store,structuredClone(request)),repeated=await requests.run(f.tools.store,request);assert.deepEqual(first,repeated);
 f=await proposed(t);shown=await review(f);request=decision(f,shown,'accept');await withDb(f,db=>db.run('update note_pages set revision=revision+1 where id=?1',[f.page]));
 await assert.rejects(requests.run(f.tools.store,structuredClone(request)),error=>{assert.ok(error instanceof requests.Failure);assert.equal(error.status,'failed');return true;});await assert.rejects(requests.run(f.tools.store,request),error=>{assert.ok(error instanceof requests.Failure);assert.equal(error.status,'failed');return true;});await assert.rejects(requests.run(f.tools.store,decision(f,shown,'reject')));
});
test('live_unknown_requests_are_not_replayed_and_dead_process_requests_resume_by_original_identity',async t=>{
 const f=await proposed(t),shown=await review(f),request=decision(f,shown,'accept'),hash=createHash('sha256').update(DecisionSerde.encode(request)).digest('hex');
 await withDb(f,db=>db.run("insert into agent_note_decision_requests(request_id,conversation_id,input_sha256,owner_boot,owner_pid,state) values(?1,?2,?3,?4,?5,'running')",[request.requestId,request.conversationId,hash,f.tools.store.textPatchBoot(),process.pid]));
 await assert.rejects(requests.run(f.tools.store,structuredClone(request)),error=>{assert.ok(error instanceof requests.Failure);assert.equal(error.status,'unknown');return true;});
 await withDb(f,db=>db.run("update agent_note_decision_requests set owner_boot='previous-process',owner_pid=2147483647 where request_id=?1",[request.requestId]));const receipt=await requests.run(f.tools.store,structuredClone(request));assert.equal(receipt.requestId,request.requestId);
});
test('conversation_deletion_releases_candidates_receipts_and_read_caches',async t=>{const f=await proposed(t);await withDb(f,async db=>{await db.run('delete from agent_conversations where id=?1',[f.tools.record.conversation_id]);for(const table of ['agent_note_patch_candidates','agent_text_read_scopes','agent_text_patch_calls'])assert.equal(await scalar(db,`select count(*) from ${table}`),0n);});});
