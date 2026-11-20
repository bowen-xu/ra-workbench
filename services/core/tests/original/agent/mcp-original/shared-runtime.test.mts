// Original mcp_runtime/plugin_sharing_tests.rs and thread_hint.rs complete helpers and assertions.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {randomUUID} from 'node:crypto';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {ConfiguredServer} from '../../../../src/agent/mcp-config.mts';import {McpRuntime} from '../../../../src/agent/mcp-runtime.mts';import {temporary} from '../process-original/fixture.mts';import {configured,call} from './fixture.mts';
const script=(name:string)=>readFileSync(new URL('./scripts/'+name+'.sh',import.meta.url),'utf8');
function server(id:string,environment:string,receipt:string){return new ConfiguredServer(id,environment,'r1',{kind:'stdio',program:'/bin/sh',arguments:['-c',script('sharing'),'fixture',receipt],directory:tmpdir()},new Map(),null,true);}
test('two_consumers_share_one_connection_and_leaving_does_not_restart_or_revoke_it',async t=>{
  const directory=temporary(t),firstReceipt=join(directory,'first'),secondReceipt=join(directory,'second'),identity=randomUUID(),firstId=`first-${identity}`,secondId=`second-${identity}`;
  await using runtime=await McpRuntime.build([server(firstId,identity,firstReceipt),server(secondId,identity,secondReceipt)],new Set([firstId,secondId]),2000);await using one=runtime.scoped(new Set([firstId,secondId]));await using two=runtime.scoped(new Set([firstId]));
  assert.equal(one.definitions().length,2);assert.equal(two.definitions().length,1);assert.equal(two.resolveName(`${secondId}__echo`),'registered');assert.throws(()=>two.validate(call(`${secondId}__echo`,'unselected')));
  const firstPid=(await one.authorizeAndExecute(call(`${firstId}__echo`,'one-call'))).content,distinctPid=(await one.authorizeAndExecute(call(`${secondId}__echo`,'second-identity'))).content;assert.notEqual(firstPid,distinctPid);
  await one[Symbol.asyncDispose]();await runtime[Symbol.asyncDispose]();const sharedPid=(await two.authorizeAndExecute(call(`${firstId}__echo`,'two-call'))).content;assert.equal(firstPid,sharedPid);await two[Symbol.asyncDispose]();assert.equal(readFileSync(firstReceipt,'utf8'),'initialized\n');assert.equal(readFileSync(secondReceipt,'utf8'),'initialized\n');
});
test('approved_notes_hint_uses_host_metadata_and_no_arguments',async()=>{const runtime=await McpRuntime.build([configured('notes',true,script('thread-hint'))],new Set(['notes']),2000);assert.equal(await runtime.threadHint('00000000-0000-0000-0000-000000000001'),' saved notes ');await runtime[Symbol.asyncDispose]();});
