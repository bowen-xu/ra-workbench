import {must} from '../model-contracts-original/fixture.mts';
// Original session_commands/tests.rs complete old-v67 database and exact shared wire fixtures.
import test from 'node:test';import assert from 'node:assert/strict';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';import {decodeAgentEvent} from '@research-assistant/agent-core/protocol';
import {SqliteConversationStore} from '../../../../src/agent/repository/sqlite-store.mts';import {AgentSessionService} from '../../../../src/agent/service.mts';import {readPage,HistoryResponseSerde,WaitResponseSerde} from '../../../../src/agent/session-commands.mts';
import {migrateThrough} from '../../../../../../tests/integration/data-migration-original-fixture.mts';import {db,fixture,array,id,nil,to,kind} from './fixture.mts';
test('create_retry_preserves_history_and_read_page_matches_wire_contract',async()=>{const connection=await db();await migrateThrough(connection,67);const store=new SqliteConversationStore(connection,'Session'),service=new AgentSessionService(store),events=array(fixture('agent-events-v1.json')).map(value=>decodeAgentEvent(encodeJsonValue(value))),conversation=must(events[0]).conversationId();
  const [first,retry]=await Promise.all([service.createOrOpen(conversation),service.createOrOpen(conversation)]);assert.equal(first.seq(),0n);assert.equal(retry.seq(),0n);await service.commit(conversation,events);assert.equal((await service.createOrOpen(conversation)).seq(),BigInt(events.length));
  const request={snapshotId:null,conversationId:conversation,afterSeq:0n,limit:3},response=await readPage(service,request);assert.deepEqual(to(HistoryResponseSerde,response),fixture('agent-history-v1.json'));await assert.rejects(readPage(service,{...request,afterSeq:999n}));await assert.rejects(readPage(service,{...request,limit:0}));
  await connection.run("update agent_items set payload_json = json_set(payload_json, '$.conversationId', ?1) where ordinal = 0",[nil]);await assert.rejects(readPage(service,request),kind('Corrupt'));
});
test('wait_response_matches_shared_fixture_for_change_and_timeout',()=>{const actual=[4n,null].map(watermark=>to(WaitResponseSerde,{schemaVersion:1,conversationId:id(1),afterSeq:3n,watermark,events:null,resyncRequired:null}));assert.deepEqual(actual,fixture('agent-history-wait-v1.json'));});
