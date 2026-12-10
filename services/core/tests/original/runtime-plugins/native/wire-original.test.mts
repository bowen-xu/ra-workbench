import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
/** Original native/wire/tests.rs for active preview and project-files protocols. */
import assert from'node:assert/strict';import test from'node:test';import*as writing from'@research-assistant/workbench-backend-sdk/protocol';import*as projects from'@research-assistant/workbench-backend-sdk/project-files-protocol';import{decodeJsonValue,encodeJsonValue,type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{WireRequest,WireFailure}from'../../../../src/runtime-plugins/native/wire.mts';
function writingRequest():writing.Request{return{protocolVersion:1,pluginId:writing.PLUGIN_ID,packageKey:'a'.repeat(64),instanceId:'8cbfd428-3ac1-4bce-b4f6-d41f31063d8e',requestId:'590c18c0-52f2-4905-8e39-23e082778384',body:{kind:'initialize'}};}
function projectRequest():projects.Request{return{protocolVersion:2,pluginId:projects.PLUGIN_ID,packageKey:'a'.repeat(64),instanceId:'8cbfd428-3ac1-4bce-b4f6-d41f31063d8e',requestId:'590c18c0-52f2-4905-8e39-23e082778384',body:{kind:'initialize'}};}
const frame=(bytes:Uint8Array)=>bytes.subarray(0,bytes.length-1);function object(value:JsonValue|undefined):Record<string,JsonValue>{assert.ok(isJsonObject(value));return value;}
const code=(expected:string)=>(cause:unknown)=>cause instanceof WireFailure&&cause.code===expected;
test('finite_adapter_keeps_active_sdk_codecs_and_expected_response_kinds',()=>{
 const request=writingRequest(),wire=new WireRequest({kind:'writing',request});assert.deepEqual(wire.encode(),writing.encodeRequest(request));const response=writing.responseForRequest(request,{kind:'initialized',capability:writing.CAPABILITY_ID,version:1}),decoded=wire.decodeResponse(frame(writing.encodeResponse(response)));assert.equal(decoded.kind,'writing');assert.ok(decoded.kind==='writing'&&decoded.body.kind==='initialized');
 const proj=projectRequest(),projWire=new WireRequest({kind:'projects',request:proj});assert.deepEqual(projWire.encode(),projects.encodeRequest(proj));const projResponse=projects.responseForRequest(proj,{kind:'initialized',capability:projects.CAPABILITY_ID,version:1}),projDecoded=projWire.decodeResponse(frame(projects.encodeResponse(projResponse)));assert.ok(projDecoded.kind==='projectBody'&&projDecoded.body.kind==='initialized');
});
test('finite_adapter_rejects_identity_kind_and_cross_profile_responses',()=>{
 const request=projectRequest(),wire=new WireRequest({kind:'projects',request}),response=projects.responseForRequest(request,{kind:'initialized',capability:projects.CAPABILITY_ID,version:1});
 for(const field of['packageKey','instanceId','requestId']){const value=object(decodeJsonValue(projects.ResponseSerde.encode(response)));value[field]=field==='packageKey'?'b'.repeat(64):'bc27daa2-3ef5-43b5-bc5b-e9ca02081b12';assert.throws(()=>wire.decodeResponse(encodeJsonValue(value)),code('plugin_host_response_mismatch'));}
 const wrongKind=projects.responseForRequest(request,{kind:'shutdownComplete'});assert.throws(()=>wire.decodeResponse(frame(projects.encodeResponse(wrongKind))),code('plugin_host_response_mismatch'));
 const crossProfile=writing.responseForRequest(writingRequest(),{kind:'initialized',capability:writing.CAPABILITY_ID,version:1});assert.throws(()=>wire.decodeResponse(frame(writing.encodeResponse(crossProfile))),code('plugin_host_protocol_invalid'));
});
