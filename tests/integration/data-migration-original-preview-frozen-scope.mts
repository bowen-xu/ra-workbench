// Direct port: preview_prepare/tests/frozen_scope.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import {decodeJsonValue,encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PreviewFixture} from './data-migration-original-preview-fixture.mts';
test('empty_materialized_context_is_invalid_and_does_not_claim_or_block_the_queue',async()=>{
 const f=await PreviewFixture.create();(f.rawSubmission().context as Record<string,unknown>).files=[];const before=await f.queue();await assert.rejects(f.db.prepareQueuePreview(f.intent,f.source()),error=>error.kind==='Invalid'&&error.diagnostic().safeCause==='workspace_context_invalid'&&error.diagnostic().phase==='queue-prepare-context'&&error.diagnostic().operationId===f.intent.requestId);assert.equal((await f.queue()).equals(before),true);const observer=await f.observer();assert.deepEqual(await f.counts(observer),[0,0,0]);await f.db.withGuard(async()=>{});assert.equal((await f.db.readQueuePreviewPrepareStatus(f.intent)).kind,'notFound');await observer.close();await f.close();
});
test('frozen_record_scope_tampering_never_becomes_a_committed_preparation',async()=>{
 for(const empty of [false,true]){const f=await PreviewFixture.create(),prepared=await f.prepare(),input=structuredClone(prepared.record.input);if(empty)input.context=[];else{const source=input.context[0]!,anchor=decodeJsonValue(Buffer.from(source.anchor!)) as Record<string,unknown>;anchor.manuscriptId=randomUUID();source.anchor=new TextDecoder().decode(encodeJsonValue(anchor));}await f.db.raw.run(sql=>sql.run('update agent_submissions set input_json=?3 where conversation_id=?1 and request_id=?2',f.intent.conversationId,f.intent.requestId,new TextDecoder().decode(SubmissionInputSerde.encode(input))));await assert.rejects(f.db.readQueuePreviewPrepareStatus(f.intent),error=>error.kind==='Corrupt');await f.db.withGuard(async()=>{});await assert.rejects(f.db.replayQueuePreviewPrepare(f.intent),error=>error.kind==='Corrupt');await assert.rejects(f.db.lock());const observer=await f.observer();assert.deepEqual(await f.counts(observer),[1,1,1]);await observer.close();await f.close();}
});
