// Original packages/agent-core/tests/instructions.rs at Workbench c54f796.
import assert from 'node:assert/strict';
import test from 'node:test';
import {assembleInstructions,candidateFilenames,InstructionError,InstructionFragmentSerde,type InstructionDocument} from '@research-assistant/agent-core/instructions';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
const doc=(environment:string,scope:string,text:string):InstructionDocument=>({environment_id:environment,scope_id:scope,source_id:'AGENTS.md',revision:'hash-v1',text});
test('candidates_preserve_override_and_fallback_priority_without_paths',()=>{
 assert.deepEqual(candidateFilenames(['','GUIDE.md','AGENTS.md','GUIDE.md']),['AGENTS.override.md','AGENTS.md','GUIDE.md']);
 for(const invalid of ['../AGENTS.md','folder/guide','C:guide','..','guide\n.md','a\\b'])assert.throws(()=>candidateFilenames([invalid]),error=>error instanceof InstructionError&&error.code==='InvalidFilename');
});
test('scopes_and_versions_survive_cross_environment_budget_exhaustion',()=>{
 const result=assembleInstructions([doc('workspace','root','abc'),doc('workspace','section','中文'),doc('notes','profile','later')],7n);
 assert.deepEqual(result.map(part=>part.text),['abc','中','']);assert.equal(result[1]!.disposition,'truncated');assert.equal(result[1]!.originalBytes,6n);assert.equal(result[1]!.scopeId,'section');assert.equal(result[2]!.disposition,'budgetExcluded');assert.equal(result[2]!.environmentId,'notes');assert.equal(result[2]!.revision,'hash-v1');
});
test('empty_sources_do_not_spend_budget_and_invalid_provenance_is_rejected',()=>{
 const result=assembleInstructions([doc('workspace','root','  '),doc('workspace','nested','ok')],2n);assert.equal(result[0]!.disposition,'empty');assert.equal(result[1]!.text,'ok');
 assert.throws(()=>assembleInstructions([doc('','root','text')],5n),error=>error instanceof InstructionError&&error.code==='InvalidSource');
 const limited=assembleInstructions([doc('workspace','root','中')],1n);assert.equal(limited[0]!.text,'');assert.equal(limited[0]!.disposition,'truncated');
});
test('assembled fragment uses the one original camelCase Serde model',()=>{
 const part=assembleInstructions([doc('workspace','root','中')],3n)[0]!;
 const wire=InstructionFragmentSerde.encode(part);assert.deepEqual(decodeJsonValue(wire),{environmentId:'workspace',scopeId:'root',sourceId:'AGENTS.md',revision:'hash-v1',originalBytes:3n,text:'中',disposition:'included'});
 assert.deepEqual(InstructionFragmentSerde.decode(wire),part);
});
