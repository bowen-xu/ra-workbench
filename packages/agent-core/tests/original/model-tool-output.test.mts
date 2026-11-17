// All original inline model/tool_output.rs tests, Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {tool_output as output} from '@research-assistant/agent-core/model';
const size=(value:string)=>BigInt(Buffer.byteLength(value));const MAX=(1n<<64n)-1n;
test('preserves_small_and_empty_outputs',()=>{assert.equal(output.truncateMiddleChars('',0n),'');assert.equal(output.truncateMiddleChars('hello',5n),'hello');assert.equal(output.truncateMiddleChars('abcdef',0n),'…6 chars truncated…');});
test('preserves_prefix_suffix_and_utf8_boundaries',()=>{assert.equal(output.truncateMiddleChars('hello world',10n),'hello…1 chars truncated…world');assert.equal(output.truncateMiddleChars('😀abc😀',10n),'😀a…1 chars truncated…c😀');assert.equal(output.truncateMiddleChars('😀😀😀😀😀',2n),'…5 chars truncated…');});
test('token_policy_matches_codex_estimation_and_utf8_boundaries',()=>{
 assert.equal(output.truncateMiddleTokens('',0n),'');assert.equal(output.truncateMiddleTokens('abcdef',0n),'…2 tokens truncated…');assert.equal(output.truncateMiddleTokens('short output',100n),'short output');assert.equal(output.truncateMiddleTokens('😀😀😀😀😀😀😀😀😀😀\nsecond line with text\n',8n),'😀😀😀😀…8 tokens truncated… line with text\n');assert.equal(output.truncateMiddleTokens('hello',MAX),'hello');
});
test('model_policy_applies_serialization_allowance_and_local_hard_cap',()=>{
 const input='🦀hello'.repeat(100);assert.equal(output.projectToolOutput(input,{kind:'tokens',limit:10n},1000n),output.truncateMiddleTokens(input,12n));assert.equal(output.projectToolOutput(input,{kind:'bytes',limit:10n},1000n),output.truncateMiddleChars(input,12n));
 for(const kind of ['bytes','tokens'] as const){const view=output.projectToolOutput(input,{kind,limit:MAX},40n);assert.notEqual(view,null);assert.ok(size(view??'')<=40n);assert.ok(output.isBoundedToolOutput(input,view??''));assert.equal(output.projectToolOutput(input,{kind,limit:MAX},5n),null);}
 assert.equal(output.projectToolOutput('ok',{kind:'tokens',limit:0n},100n),'…1 tokens truncated…');assert.equal(output.projectToolOutput(input,null,40n),output.boundedToolOutput(input,40n));
});
test('token_projection_must_not_be_reapplied_as_a_full_fact',()=>{const input='a'.repeat(100),policy={kind:'tokens',limit:5n} as const,view=output.projectToolOutput(input,policy,100n);assert.notEqual(view,null);assert.notEqual(output.projectToolOutput(view??'',policy,100n),view);});
test('recognizes_token_views_only_when_derived_from_the_same_fact',()=>{
 for(const input of ['a'.repeat(300),'😀ab🦀'.repeat(60),'…12 tokens truncated…'.repeat(30)])for(let budget=0n;budget<=100n;budget+=1n){const view=output.truncateMiddleTokens(input,budget);assert.ok(output.isBoundedToolOutput(input,view));if(view!==input)assert.equal(output.isBoundedToolOutput(input,view+'x'),false);}
});
test('hard_cap_includes_the_marker_and_never_splits_utf8',()=>{const input='😀hello🌏 world'.repeat(10),view=output.boundedToolOutput(input,40n);assert.notEqual(view,null);assert.ok(size(view??'')<=40n);assert.ok(view?.includes('chars truncated'));assert.equal(output.boundedToolOutput(input,5n),null);assert.equal(output.boundedToolOutput('a',1n),'a');});
test('recognizes_only_views_generated_from_the_full_result',()=>{
 for(const input of ['a'.repeat(300),'😀ab🦀'.repeat(60)]){for(let budget=24n;budget<=150n;budget+=1n){const view=output.boundedToolOutput(input,budget);if(view!==null)assert.ok(output.isBoundedToolOutput(input,view));assert.ok(output.isBoundedToolOutput(input,output.truncateMiddleChars(input,budget)));}assert.equal(output.isBoundedToolOutput(input,'fabricated result'),false);}
});
test('recognizes_small_codex_byte_views_without_accepting_fabricated_history',()=>{
 for(const input of ['a'.repeat(300),'😀ab🦀'.repeat(60)])for(let budget=0n;budget<24n;budget+=1n){const view=output.truncateMiddleChars(input,budget);assert.ok(output.isBoundedToolOutput(input,view));assert.equal(output.isBoundedToolOutput(input,view+'x'),false);}
});
