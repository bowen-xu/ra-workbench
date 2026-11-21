import {copyDto} from '../../../serde-value.mts';
/** Original analysis_prompt.rs; original shared SDK prompt bytes and real grants. */
import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import type {TaskPromptInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import {PaperTaskPromptSerde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {grants} from '../../../../../src/agent/context-session/resource-grants.mts';
import {promptResource} from '../../../../../src/ai/structured-generation-support.mts';
import {findByPaper} from '../../../../../src/structured-resources.mts';
import {actualPackage} from './actual-package-fixture.mts';import {seed} from './actual-paper-preparation-fixture.mts';import * as protocol from './protocol.mts';
import {Fixture,withDb,scalar,object,array,must,requiresPackage} from './actual-matrix-fixture.mts';
test('actual_package_analysis_prompt_preserves_core_grants_text_and_composer_bindings',requiresPackage,async t=>{
  const[catalog,key]=await actualPackage(),f=await Fixture.create(t);await seed(f);const context=await withDb(f.store,async db=>{const reading=await findByPaper(db,'paper','structuredReading');return grants(db,[{kind:'paper',resourceId:'paper',attachmentId:'selected',pageIndex:null},{kind:'structuredObject',resourceId:reading.id,access:'readWrite'}],null);});
  const input:TaskPromptInputV1={taskTemplate:await readFile(new URL('../../../../../../../.dependencies/sdk/web/core/prompts/structured-task.md',import.meta.url),'utf8'),readingContract:await readFile(new URL('../../../../../../../.dependencies/sdk/web/core/prompts/structured-reading-contract.md',import.meta.url),'utf8'),sources:context.flatMap(source=>{const resource=promptResource(source);return resource===null?[]:[{source:structuredClone(source),resource}];}),kind:'structuredReading',profile:null,preferences:''},expected=await protocol.renderPrompt(input);await f.bindActualPackage(catalog,key);assert.equal(f.store.generationPolicySource(),null);const[result,origin]=await f.service.renderAnalysisTaskPrompt(key,structuredClone(input));assert.ok('Ok'in result);if(!('Ok'in result))assert.fail('original task renderer result');const actual=result.Ok;assert.deepEqual(actual,expected);assert.equal(origin.packageKey,key);assert.ok(origin.nativeRequestId.length>0);const value=object(decodeJsonValue(PaperTaskPromptSerde.encode(actual)));assert.ok(array(value.userInput).every(item=>!Object.hasOwn(object(object(item).target),'revision')));
  const readonly=copyDto(input);readonly.sources=readonly.sources.filter(entry=>typeof entry.resource==='object'&&'paper'in entry.resource);const[rejected]=await f.service.renderAnalysisTaskPrompt(key,readonly);assert.deepEqual(rejected,{Err:{kind:'invalidInput',message:'内部任务目标未授予读写权限，请在上下文管理中选择目标并允许读写'}});assert.equal(await withDb(f.store,db=>scalar(db,'select count(*) from paper_analysis_workflows')),0);await f.service.shutdown();
});
