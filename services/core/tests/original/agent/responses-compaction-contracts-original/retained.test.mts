// Original execution/compaction/retained/tests.rs three tests and full legacy image fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {ModelMessage,ContentPart} from '@research-assistant/agent-core/model';
import {ConversationProjection} from '@research-assistant/agent-core/protocol';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {storeMessages,type ContextCheckpoint} from '@research-assistant/agent-core/context/checkpoint';
import {RunError} from '@research-assistant/agent-core/runner';
import {retainedUsers} from '../../../../src/agent/execution/compaction/retained.mts';
import {borrowMutable} from './budget-fixture.mts';
const user=(text:string):ModelMessage=>({kind:'user',content:[{kind:'text',text}],sourceItemId:null});
const image=():ContentPart=>({kind:'image',mediaType:'image/png',bytes:Buffer.from('synthetic frozen bytes')});
function legacy():[ConversationProjection,ContextCheckpoint,ModelMessage[]] {
  const id=randomUUID(),source=[user('first'),{kind:'user',content:[{kind:'text',text:'old frozen rule'},image()],sourceItemId:null} as ModelMessage,user('newest')];
  const checkpoint:ContextCheckpoint={schema_version:2,window_id:randomUUID(),conversation_id:id,turn_id:randomUUID(),source_watermark:0n,
    previous_window_id:null,binding:{model:{providerId:'fixture',modelId:'fixture',revision:null},strategy_id:'fixture.v2',state_schema:1,kind:'remote_opaque'},
    credential_scope_id:null,phase:'mid_turn',output:{kind:'remote_opaque',value:{type:'compaction',encrypted_content:'synthetic'}},
    retained:storeMessages([source[0]!,source[2]!]),canonical_context:{before_retained:1n,messages:storeMessages([source[1]!] )}};
  return [ConversationProjection.new(ConversationId.fromUuid(id)),checkpoint,source];
}
test('legacy_canonical_images_keep_explicit_slot_without_old_rules_or_text_association',()=>{
  const [history,original,source]=legacy(),checkpoint=borrowMutable(original);
  const retained=retainedUsers(history,checkpoint,10000n,source,null,new Map());assert.equal(retained.length,3);
  const first=retained[0],middle=retained[1],last=retained[2];
  assert.ok(first?.kind==='user'&&first.content.length===1&&first.content[0]?.kind==='text'&&first.content[0].text==='first');
  assert.ok(middle?.kind==='user'&&middle.content.length===1&&middle.content[0]?.kind==='image');
  assert.ok(last?.kind==='user'&&last.content.length===1&&last.content[0]?.kind==='text'&&last.content[0].text==='newest');
  checkpoint.retained=storeMessages(retained);checkpoint.canonical_context=null;
  const again=retainedUsers(history,checkpoint,10000n,retained,null,new Map());assert.deepEqual(storeMessages(again),checkpoint.retained);
});
test('referenced_legacy_image_missing_from_authorized_source_fails',()=>{
  const [history,checkpoint]=legacy();assert.throws(()=>retainedUsers(history,checkpoint,10000n,[user('newest')],null,new Map()));
});
test('newest_retained_attachment_without_text_policy_cannot_be_silently_dropped',()=>{
  const [history,original]=legacy(),checkpoint=borrowMutable(original);checkpoint.canonical_context=null;
  const source:ModelMessage[]=[{kind:'user',content:[image()],sourceItemId:null}];checkpoint.retained=storeMessages(source);
  assert.throws(()=>retainedUsers(history,checkpoint,1n,source,null,new Map()),(error:unknown)=>error instanceof RunError&&error.code==='Budget');
});
