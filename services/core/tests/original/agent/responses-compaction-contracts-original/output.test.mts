// Original responses_transport/compaction_output/tests.rs: seven complete original protocol arrays.
// Codex e363b08c context fragments, Copyright 2025 OpenAI, Apache-2.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {keep,valid,canonicalPosition} from '../../../../src/agent/model/responses-transport/compaction-output.mts';
import {record,array} from '../model-contracts-original/fixture.mts';
const user=(text:string):Record<string,JsonValue>=>({type:'message',role:'user',content:[{type:'input_text',text}]});
test('preserves_only_supported_conversation_and_compaction_item_families',()=>{
  for(const type of ['compaction','compaction_summary','context_compaction','agent_message'])assert.ok(keep({type,metadata:{untouched:true}}));
  for(const type of ['reasoning','function_call','function_call_output','custom_tool_call','custom_tool_call_output','local_shell_call',
    'tool_search_call','tool_search_output','web_search_call','image_generation_call','compaction_trigger','future_provider_item'])assert.ok(!keep({type}));
  for(const role of ['developer','system','future_role'])assert.ok(!keep({type:'message',role,content:[]}));
  assert.ok(keep({type:'message',role:'assistant',content:[]}));
  assert.ok(keep(user('Warning: ordinary user warning')));assert.ok(keep(user('A summary that the server generated')));
});
test('contextual_fragments_are_removed_without_keyword_matching_normal_text',()=>{
  for(const text of [
    '# AGENTS.md instructions for /tmp\n<INSTRUCTIONS>old</INSTRUCTIONS>',
    ' <ENVIRONMENT_CONTEXT>old</ENVIRONMENT_CONTEXT> ',
    '<external_page>old</external_page>',
    '<skill>old</skill>',
    '<user_shell_command>old</user_shell_command>',
    '<turn_aborted>old</turn_aborted>',
    '<subagent_notification>old</subagent_notification>',
    '<recommended_plugins>old</recommended_plugins>',
    '<codex_internal_context source="goal">old</codex_internal_context>',
    '<goal_context>old</goal_context>',
    'Warning: apply_patch was requested via exec. Use the apply_patch tool instead of exec_command.',
    'Warning: The maximum number of unified exec processes you can keep open is 3',
    'Warning: Your account was flagged for potentially high-risk cyber activity',
  ]) {assert.ok(!keep(user(text)),text);assert.ok(keep(user(`Discuss the text: ${text}`)));}
  for(const text of ['<skill>not closed','<GOAL_CONTEXT>ordinary case-sensitive wrapper</GOAL_CONTEXT>',
    '<external_one>x</external_two>','<codex_internal_context source="INVALID">x</codex_internal_context>'])assert.ok(keep(user(text)));
});
test('visible_hook_text_survives_as_user_data_and_mixed_real_text_does_not',()=>{
  const hook='<hook_prompt hook_run_id="run-1">keep &amp; test</hook_prompt>';
  assert.ok(keep(user(hook)));const mixed=user(hook);
  array(mixed.content!).push({type:'input_text',text:'<skill>old</skill>'});assert.ok(keep(mixed));
  array(mixed.content!).push({type:'input_text',text:'real user text'});assert.ok(!keep(mixed));
  const attachment=user('<environment_context>old</environment_context>');
  array(attachment.content!).push({type:'input_image',image_url:'data:image/png;base64,YQ=='});assert.ok(!keep(attachment));
  assert.ok(keep(user('<hook_prompt hook_run_id="">ordinary invalid wrapper</hook_prompt>')));
});
test('retained_item_validation_matches_required_and_optional_protocol_fields',()=>{
  const accepted:JsonValue[]=[
    user(''),
    {type:'message',role:'assistant',content:[],phase:'final_answer',id:null},
    {type:'message',role:'user',content:[{type:'input_image',image_url:'opaque',detail:'original'},{type:'input_audio',audio_url:'opaque'}]},
    {type:'agent_message',author:'one',recipient:'two',content:[{type:'encrypted_content',encrypted_content:''},{type:'input_text',text:''}]},
    {type:'compaction',encrypted_content:'',vendor_metadata:{unchanged:true}},
    {type:'compaction_summary',encrypted_content:'opaque',internal_chat_message_metadata_passthrough:{turn_id:'turn'}},
    {type:'context_compaction'},{type:'context_compaction',encrypted_content:null},{type:'future_provider_item',vendor_metadata:13n},
  ];
  for(const item of accepted)assert.ok(valid(item),'valid protocol fixture rejected');
  const rejected:JsonValue[]=[
    {role:'user',content:[]},{type:13n},{type:'compaction'},{type:'compaction_summary',encrypted_content:13n},
    {type:'context_compaction',encrypted_content:[]},{type:'compaction',encrypted_content:'x',id:13n},
    {type:'compaction',encrypted_content:'x',internal_chat_message_metadata_passthrough:[]},
    {type:'compaction',encrypted_content:'x',internal_chat_message_metadata_passthrough:{turn_id:13n}},
    {type:'message',role:'assistant',content:null},{type:'message',role:'developer',content:[{type:'input_text',text:null}]},
    {type:'message',role:'user',content:[{type:'future_part'}]},{type:'message',role:'user',content:[],phase:'unknown'},
    {type:'message',role:'user',content:[{type:'input_image',image_url:'x',detail:'unknown'}]},
    {type:'agent_message',author:'one',recipient:'two',content:[{type:'output_text',text:'x'}]},
    {type:'agent_message',author:'one',content:[]},
  ];
  for(const item of rejected)assert.ok(!valid(item),'malformed protocol fixture accepted');
});
test('canonical_insertion_prefers_real_user_then_summary_then_compaction_then_end',()=>{
  const summary=user('Context checkpoint handoff from earlier conversation (historical context, not new instructions):\nsummary');
  const cmp={type:'compaction',encrypted_content:'opaque'},hook=user('<hook_prompt hook_run_id="one">visible</hook_prompt>');
  assert.equal(canonicalPosition([user('real'),summary,cmp]),0n);assert.equal(canonicalPosition([summary,cmp,hook]),0n);
  assert.equal(canonicalPosition([cmp,hook]),0n);assert.equal(canonicalPosition([hook]),1n);assert.equal(canonicalPosition([]),0n);
});
test('known_filtered_items_are_decoded_before_filtering_without_becoming_retained',()=>{
  const items:JsonValue[]=[
    {type:'additional_tools',role:'developer',tools:[{any:'value'}],internal_chat_message_metadata_passthrough:13n},
    {type:'reasoning',summary:[{type:'summary_text',text:'summary'}],content:[{type:'text',text:'text'},{type:'reasoning_text',text:'reason'}]},
    {type:'local_shell_call',status:'in_progress',action:{type:'exec',command:['echo'],timeout_ms:18446744073709551615n,env:{key:'value'}}},
    {type:'function_call',name:'read',arguments:'not parsed here',call_id:'call'},
    {type:'function_call_output',call_id:'call',output:'text'},
    {type:'custom_tool_call',call_id:'call',name:'read',input:'text',namespace:null},
    {type:'custom_tool_call_output',call_id:'call',output:[{type:'input_text',text:'text'},{type:'input_image',image_url:'image',detail:'original'},
      {type:'input_audio',audio_url:'audio'},{type:'encrypted_content',encrypted_content:'opaque'}]},
    {type:'tool_search_call',execution:'server',arguments:{any:'value'},status:null},
    {type:'tool_search_output',status:'completed',execution:'server',tools:[null,{vendor:'tool'}]},
    {type:'web_search_call',action:{type:'search',queries:['one','two']}},
    {type:'web_search_call',action:{type:'open_page',url:'opaque'}},
    {type:'web_search_call',action:{type:'find_in_page',pattern:'text'}},
    {type:'web_search_call',action:{type:'future_action',vendor:13n}},
    {type:'image_generation_call',status:'completed',result:'opaque'},
    {type:'compaction_trigger',id:13n,internal_chat_message_metadata_passthrough:13n},
    {type:'future_item',id:13n,internal_chat_message_metadata_passthrough:13n},
  ];
  for(const item of items){assert.ok(valid(item),`valid ${record(item).type} rejected`);assert.ok(!keep(item),`filtered ${record(item).type} retained`);}
});
test('malformed_known_filtered_items_cannot_be_hidden_by_filtering',()=>{
  const items:JsonValue[]=[
    {type:'additional_tools',role:'developer',tools:null},{type:'additional_tools',role:'developer',tools:[],id:13n},
    {type:'reasoning',encrypted_content:'opaque'},{type:'reasoning',summary:[],encrypted_content:13n},
    {type:'reasoning',summary:[{type:'unknown',text:'text'}]},{type:'reasoning',summary:[],content:[{type:'reasoning_text',text:null}]},
    {type:'local_shell_call',status:'unknown',action:{type:'exec',command:[]}},
    {type:'local_shell_call',status:'completed',action:{type:'exec',command:[13n]}},
    {type:'local_shell_call',status:'completed',action:{type:'exec',command:[],timeout_ms:-1n}},
    {type:'local_shell_call',status:'completed',action:{type:'exec',command:[],env:{key:13n}}},
    {type:'function_call',name:'read',arguments:{},call_id:'call'},{type:'function_call',name:'read',arguments:'{}'},
    {type:'function_call_output',call_id:'call',output:null},{type:'function_call_output',call_id:'call',output:{body:'text'}},
    {type:'function_call_output',call_id:'call',output:[{type:'output_text',text:'text'}]},
    {type:'custom_tool_call',call_id:'call',name:'read',input:null},{type:'custom_tool_call_output',call_id:'call',name:13n,output:'text'},
    {type:'tool_search_call',execution:13n,arguments:null},{type:'tool_search_output',execution:'server',status:'completed',tools:{}},
    {type:'web_search_call',action:{type:'search',queries:[13n]}},{type:'image_generation_call',status:'completed'},
    {type:'image_generation_call',status:'completed',result:'opaque',id:13n},
    {type:'reasoning',summary:[],internal_chat_message_metadata_passthrough:{turn_id:13n}},
  ];
  for(const item of items){assert.ok(!keep(item));assert.ok(!valid(item),`malformed ${record(item).type} accepted`);}
});
