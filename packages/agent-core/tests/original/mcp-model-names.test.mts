// Original mcp/model_names/tests.rs at Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {normalizeModelNames} from '@research-assistant/agent-core/mcp';
import type {McpRawName} from '@research-assistant/agent-core/mcp';
import {hashSuffix,sanitize,MAX_NAME,DELIMITER} from '../../src/mcp/model-names.mts';
const raw=(server:string,name:string):McpRawName=>({server,namespace:server,callableName:name,toolName:name,connectorId:null});
test('sanitized_names_keep_raw_server_and_tool_for_routing',()=>{
 const actual=normalizeModelNames([raw('music-studio','get-strudel-guide')],true,[]);assert.equal(actual[0]?.namespace,'mcp__music_studio');assert.equal(actual[0]?.name,'get_strudel_guide');assert.equal(actual[0]?.raw.server,'music-studio');assert.equal(actual[0]?.raw.toolName,'get-strudel-guide');assert.equal(normalizeModelNames([raw('music-studio','get-strudel-guide')],true,['music-studio'])[0]?.namespace,'music_studio');
});
test('collisions_and_long_names_are_unique_bounded_and_input_order_independent',()=>{
 const input=[raw('basic-server','tool-name'),raw('basic_server','tool_name'),raw('basic-server','tool_name'),raw('server','x'.repeat(130)),raw('s'.repeat(130),'query')],output=normalizeModelNames(input,true,[]);assert.deepEqual(output,normalizeModelNames([...input].reverse(),true,[]));assert.equal(new Set(output.map(item=>item.namespace+item.name)).size,5);assert.ok(output.every(item=>item.namespace.length+item.name.length+DELIMITER.length<=MAX_NAME));const first=output.find(item=>item.raw.server==='basic-server'),second=output.find(item=>item.raw.server==='basic_server');assert.notEqual(first?.namespace,second?.namespace);assert.equal(first?.namespace,'mcp__basic_server_756d1be7d674');assert.equal(new Set(output.filter(item=>item.raw.server==='basic-server').map(item=>item.name)).size,2);
});
test('duplicate_identity_is_skipped_and_connector_identity_participates_in_disambiguation',()=>{const output=normalizeModelNames([raw('server','read'),raw('server','read'),{...raw('server','read'),connectorId:'connector'}],true,[]);assert.equal(output.length,2);assert.notEqual(output[0]?.namespace,output[1]?.namespace);});
test('hash_suffix_matches_upstream_sha1_encoding',()=>{assert.equal(hashSuffix('abc'),'_a9993e364706');assert.equal(sanitize('中.a-b'),'__a_b');assert.equal(sanitize(''),'_');});
