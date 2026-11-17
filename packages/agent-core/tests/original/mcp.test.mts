// Original mcp.rs and mcp/thread_hint.rs inline assertions, Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {decodeRequest,decodeResponse,encodeRequest,encodeResponse,validateRequest,RequestSerde,decodeToolsList,decodeToolResult,decodeThreadHint,FrameDecoder,McpError,MAX_FRAME_BYTES} from '@research-assistant/agent-core/mcp';
import type {Request,Response} from '@research-assistant/agent-core/mcp';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
const bytes=(text:string)=>new TextEncoder().encode(text),code=(expected:string)=>(error:unknown)=>error instanceof McpError&&error.code===expected;
const response=(value:import('@research-assistant/workbench-backend-sdk/json-wire').JsonValue,id=1n):Response=>({jsonrpc:'2.0',id,result:{some:value},error:null});
test('validates_supported_tool_call_and_rejects_unknown_method',()=>{
 const request=decodeRequest(bytes('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"literature__search"}}'));assert.equal(request.id,1n);const unknown={...request,method:'shell/exec'};assert.throws(()=>validateRequest(unknown),code('UnsupportedMethod'));assert.throws(()=>validateRequest({...unknown,method:'tools/call',params:{name:'literature__search',arguments:[]}}),code('InvalidTool'));
});
test('enforces_jsonrpc_response_shape_and_frame_budget',()=>{
 const value=response({ok:true},2n);assert.equal(encodeResponse(value)[0],123);assert.equal(encodeRequest({jsonrpc:'2.0',id:7n,method:'tools/list',params:{}})[0],123);assert.deepEqual(decodeResponse(encodeResponse(value),2n),value);assert.throws(()=>decodeResponse(encodeResponse(value),3n),code('InvalidRequest'));assert.throws(()=>encodeResponse({...value,error:{code:-1n,message:'no'}}),code('InvalidRequest'));
 const oversized:Request={jsonrpc:'2.0',id:1n,method:'initialize',params:{x:'a'.repeat(MAX_FRAME_BYTES)}};assert.doesNotThrow(()=>validateRequest(oversized));assert.throws(()=>decodeRequest(RequestSerde.encode(oversized)),code('FrameBudget'));
});
test('decodes_fragmented_crlf_frames_without_merging_messages',()=>{
 const decoder=new FrameDecoder();assert.deepEqual(decoder.push(bytes('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\r')),[]);const frames=decoder.push(bytes('\n{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n'));assert.equal(frames.length,2);assert.equal(decodeRequest(frames[0]??new Uint8Array()).id,1n);assert.equal(decodeRequest(frames[1]??new Uint8Array()).id,2n);assert.equal(decoder.isEmpty(),true);
});
test('rejects_oversized_partial_frame_before_growth',()=>{assert.throws(()=>new FrameDecoder().push(new Uint8Array(MAX_FRAME_BYTES).fill(120)),code('FrameBudget'));});
test('default_decoder_keeps_legacy_chunk_budget_and_exact_limit_rejection',()=>{
 for(const decoder of [new FrameDecoder(),new FrameDecoder()]){const exact=new Uint8Array(MAX_FRAME_BYTES).fill(120);exact[exact.length-1]=10;assert.throws(()=>decoder.push(exact),code('FrameBudget'));assert.equal(decoder.isEmpty(),true);assert.throws(()=>decoder.push(bytes('a\n'.repeat(MAX_FRAME_BYTES/2))),code('FrameBudget'));assert.equal(decoder.isEmpty(),true);}
});
test('explicit_budget_is_per_frame_inclusive_and_counts_crlf',()=>{
 const decoder=FrameDecoder.withMaxFrameBytes(4);assert.deepEqual(decoder.push(bytes('ab\r\ncde\na\n')),['ab','cde','a'].map(bytes));assert.deepEqual(decoder.push(bytes('abc')),[]);assert.deepEqual(decoder.push(bytes('\n')),[bytes('abc')]);assert.throws(()=>decoder.push(bytes('abcd\n')),code('FrameBudget'));assert.throws(()=>FrameDecoder.withMaxFrameBytes(0).push(bytes('a')));assert.throws(()=>FrameDecoder.withMaxFrameBytes(4).push(bytes('\r\n')));
});
test('projects_tool_list_and_result_without_exposing_mcp_envelope',()=>{
 const tools=decodeToolsList(response({tools:[{name:'search',description:'Find papers',inputSchema:{type:'object'}}]},9n));assert.equal(tools[0]?.name,'search');assert.deepEqual(decodeToolResult(response({content:[{type:'text',text:'one'},{type:'text',text:'two'}],isError:false},10n)),{content:'one\ntwo',isError:false});assert.deepEqual(decodeToolResult(response({content:[],structuredContent:{echo:'structured'},isError:false},11n)),{content:'{"echo":"structured"}',isError:false});
});
test('selects_only_text_preserving_order_and_whitespace',()=>{
 assert.equal(decodeThreadHint(response({content:[{text:''},{text:'  note  '},{type:'image',data:'ignored'},{text:'anchor'}],structuredContent:{private:'ignored'}})),'  note  \nanchor');assert.equal(decodeThreadHint(response({content:[],structuredContent:{text:'not a block'}})),null);
});
test('oversize_and_rpc_failure_do_not_produce_partial_hints',()=>{
 assert.throws(()=>decodeThreadHint(response({content:[{text:'x'.repeat(1048577)}]})),code('ToolBudget'));assert.throws(()=>decodeThreadHint({jsonrpc:'2.0',id:1n,result:null,error:{code:-1n,message:'failed'}}));
});
