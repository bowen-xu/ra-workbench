// Original execution/request_history_ref.rs inline projection/captured-watermark fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {AgentEvent,ConversationProjection,type EventPayload} from '@research-assistant/agent-core/protocol';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {capture} from '../../../../src/agent/execution/request-history-ref.mts';
test('active_compaction_provenance_keeps_the_frozen_watermark_and_user_identity',()=>{
  const history=ConversationProjection.new(ConversationId.fromUuid(randomUUID())),turn=randomUUID(),user=randomUUID();
  const payloads:EventPayload[]=[
    {type:'turnStarted',turnId:turn,contextSnapshotId:randomUUID(),taskKind:'regular',model:{providerId:'fixture',modelId:'fixture',revision:null}},
    {type:'itemStarted',turnId:turn,itemId:user,kind:{type:'userMessage'}},
    {type:'textDelta',turnId:turn,itemId:user,text:'input'},
    {type:'itemCompleted',turnId:turn,itemId:user},
  ];
  for(const payload of payloads)history.apply(AgentEvent.new(history.conversationId(),history.seq()+1n,1n,randomUUID(),payload));
  assert.equal(history.activeTurn(),turn);const frozen=capture(history,history.seq());
  assert.deepEqual([frozen.afterSeq,frozen.throughSeq],[4n,4n]);assert.deepEqual(frozen.turns[0]!.userItemIds,[user]);
  assert.throws(()=>capture(history,5n));
  const hookItem=randomUUID();
  const hook=AgentEvent.new(history.conversationId(),5n,1n,randomUUID(),{type:'itemAccepted',turnId:turn,itemId:hookItem,
    kind:{type:'hookPrompt',invocationId:randomUUID(),fragments:[{runId:randomUUID(),inputText:'<hook_prompt>retry</hook_prompt>'}]},
    text:'',phase:null,source:null});
  history.apply(hook);assert.deepEqual(capture(history,0n).turns[0]!.userItemIds,[user,hookItem]);
});
