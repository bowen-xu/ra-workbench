import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import type {SubmissionInput, ContextText} from '@research-assistant/agent-core/submission';
import {defineSerde, type SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {decodePayload, encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {TaskPromptInputV1Serde, PaperTaskPromptSerde, type PaperTaskPrompt} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import {CompletionProjectionV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/submission';
import {AnalysisWorkflowErrorSerde, type AnalysisWorkflowError} from '@research-assistant/workbench-backend-sdk/analysis-workflow';
import {AiError} from '../../src/ai/error.mts';
import type {AiRun} from '../../src/ai/model.mts';
import type {ProviderInput, VisionGenerationResponse} from '../../src/ai/generation-contracts.mts';
import {StructuredGenerationFacts, decorateSubmission} from '../../src/ai/structured-generation-support.mts';
import {prepare} from '../../src/ai/paper-reading-shared-transport/workflow.mts';
import {workflowFixture, workflowReply, workflowRequest, rejected, profile} from './analysis-workflow-test-fixture.mts';

const revision = 9007199254740993n;
const promptResult = defineSerde<SerdeResult<PaperTaskPrompt,AnalysisWorkflowError>>({kind:'enum',variants:[{name:'Ok',shape:{kind:'ref',resolve:()=>PaperTaskPromptSerde.shape}},{name:'Err',shape:{kind:'ref',resolve:()=>AnalysisWorkflowErrorSerde.shape}}]});

const grant:ContextText={sourceId:'target-grant',kind:'userResource',resourceId:'target',revision:'grant:v1',anchor:JSON.stringify({content:'resourceGrant',resource:{kind:'structuredObject',resourceId:'target',access:'readWrite'},contextAccess:'readWrite'}),text:'synthetic current grant'};
const submission:SubmissionInput={text:'frozen prompt',userInput:[{type:'text',text:'frozen user input',textElements:[]}],model:{providerId:'synthetic',modelId:'synthetic',revision:null},reasoningEffort:null,serviceTier:null,context:[grant],instructions:[],instructionConfigs:[],skills:[],skillInstructions:[],remoteCompactionV2:null};
const run:AiRun={id:'run',taskKind:'paper_overview',status:'running',providerId:'synthetic',modelId:'synthetic',reasoningEffort:null,pipelineVersion:'',promptVersion:'',outputSchemaVersion:1n,userGoal:'synthetic goal',scopeHash:'',inputItemCount:0n,maxInputTokens:1n,maxOutputTokens:1n,timeoutMs:1n,cloudConsentVersion:null,cloudConsentedAt:null,cancelRequested:false,inputTokens:null,outputTokens:null,cacheHitTokens:null,cacheMissTokens:null,errorCode:null,errorMessage:null,createdAt:'',startedAt:null,finishedAt:null,updatedAt:'',scopeItems:[],stages:[],overviewRetry:null,overviewProfile:profile({templateResourceId:'template',templateResourceRevision:revision}),suggestionCandidateKind:null,matrixSynthesisContext:null,sharedConversationId:null,sharedRequestId:null,sharedTurnId:null,sharedTurnOutcome:null,sharedCandidateId:null,sharedTerminalStatus:null};
async function reading(t:TestContext,grants:readonly ContextText[]=[grant]){
  const f=await workflowFixture(t),store=f.store.withNativeNoteTrace({service:f.owner,packageKey:f.key});
  // Inject data reads, preserving the production prepare/recheck, grants check, codecs, host and guard owners.
  t.mock.method(StructuredGenerationFacts.prototype,'present',async()=>true);
  t.mock.method(StructuredGenerationFacts.prototype,'run',async()=>run);
  t.mock.method(StructuredGenerationFacts.prototype,'bundle',async()=>['bundle',{id:'bundle',runId:'run',scopeHash:'',retrievalConfigVersion:'',validationStatus:'valid',createdAt:'',items:[{id:'evidence',citationKey:'k',ordinal:0n,anchorId:'anchor',paperId:'paper',paperTitle:'synthetic',attachmentId:'attachment',contentSha256:'x',pageIndex:0n,pageLabel:null,quoteExact:'quote',quotePrefix:'',quoteSuffix:'',contextText:'',relationKind:'support',validationStatus:'valid',currentAnchorStatus:'exact',createdAt:''}]}] as const);
  t.mock.method(StructuredGenerationFacts.prototype,'grants',async()=>grants);
  t.mock.method(StructuredGenerationFacts.prototype,'target',async()=>({id:'target',sourceUri:'source://target'}));
  t.mock.method(StructuredGenerationFacts.prototype,'promptTemplates',async()=>{assert.equal(f.held(),1);return ['original task template','original reading contract'] as const;});
  return {...f,store};
}
function scope(){return {kind:'submissionScope',result:{Ok:{paperId:'paper',kind:'structuredReading',attachmentIds:[],systemText:'original system instructions'}}} as const;}

test('shared workflow loads original templates and preserves exact source revisions across unlocked RPC',async t=>{
  const f=await reading(t);
  f.respond(async input=>{assert.equal(f.held(),0);const request=workflowRequest(input);if(request.kind==='submissionScope')return workflowReply(input,scope());assert.equal(request.kind,'renderPrompt');if(request.kind!=='renderPrompt')return assert.fail();const prompt=decodePayload(request.inputCborBase64,TaskPromptInputV1Serde);assert.equal(prompt.taskTemplate,'original task template');assert.equal(prompt.readingContract,'original reading contract');assert.equal(prompt.preferences,run.userGoal);assert.deepEqual(prompt.sources,[{source:grant,resource:'other'}]);assert.equal(prompt.profile?.selectionRevision,revision);return workflowReply(input,{kind:'prompt',resultCborBase64:encodePayload({Ok:{text:'rendered',userInput:submission.userInput}},promptResult)});});
  const workflow=await prepare(f.store,'conversation','request',null);assert.ok(workflow);assert.equal(workflow.promptText(),'rendered');assert.deepEqual(workflow.promptUserInput(),submission.userInput);assert.equal(f.calls.length,2);assert.equal(f.held(),0);
});
test('shared workflow refuses an ungranted write before rendering',async t=>{
  const f=await reading(t,[]);f.respond(async input=>workflowReply(input,scope()));
  const error=await rejected(()=>prepare(f.store,'conversation','request',null));assert.ok(error instanceof AiError);assert.equal(error.code(),'invalid_input');assert.match(error.message,/读写权限/u);assert.equal(f.calls.length,1);assert.equal(f.held(),0);
});
test('shared workflow rejects changed selection before rendering and retains the request identity',async t=>{
  const f=await reading(t);let current=run;t.mock.method(StructuredGenerationFacts.prototype,'run',async()=>current);
  f.respond(async input=>{current={...run,userGoal:'changed'};return workflowReply(input,scope());});
  const error=await rejected(()=>prepare(f.store,'conversation','request',null));assert.ok(error instanceof AiError);assert.equal(error.code(),'native_workflow_failed');assert.match(error.userMessage(),/plugin_host_source_changed/u);assert.match(error.userMessage(),/request=1/u);assert.equal(f.calls.length,1);assert.equal(f.held(),0);
});

test('frozen workflow retains user input, completes from exact resource receipts and detects changes after RPC',async t=>{
  const f=await reading(t);await receiptTables(f.db);let change=false;
  f.respond(async input=>{assert.equal(f.held(),0);const request=workflowRequest(input);if(request.kind==='submissionScope')return workflowReply(input,scope());assert.equal(request.kind,'completionProjection');if(request.kind!=='completionProjection')return assert.fail();const value=decodePayload(request.inputCborBase64,CompletionProjectionV1Serde);assert.deepEqual(value,{kind:'structuredReading',content:{revision},template:{kind:'notRequired'}});if(change)await f.db.run("update structured_resource_revisions set content_json='null'");return workflowReply(input,{kind:'completionProjection',result:{Ok:'original projected content'}});});
  const workflow=await prepare(f.store,'conversation','request',submission);assert.ok(workflow);assert.equal(workflow.promptText(),submission.text);assert.deepEqual(workflow.promptUserInput(),submission.userInput);assert.equal(f.calls.length,1);
  const input:ProviderInput=Object.freeze({auditText:'original',systemText:'old system',messages:Object.freeze([])});const decorated=workflow.decorate(input,submission);assert.equal(input.systemText,'old system');assert.equal(decorated.auditText,submission.text);assert.match(decorated.systemText??'',/original system instructions/u);assert.match(decorated.systemText??'',/research_resource_scope/u);assert.deepEqual(decorated.messages,[{role:'user',text:submission.text,images:[]}]);
  const response:VisionGenerationResponse={content:'provider reply',inputTokens:3n,outputTokens:4n,contextWindowTokens:null,contextWindowSource:null,rawResponse:null};
  assert.deepEqual(await workflow.complete(f.store,'conversation','request',response),{...response,content:'original projected content'});change=true;
  const error=await rejected(()=>workflow.complete(f.store,'conversation','request',response));assert.ok(error instanceof AiError);assert.match(error.userMessage(),/plugin_host_source_changed/u);assert.match(error.userMessage(),/request=3/u);assert.equal(f.held(),0);
});

async function receiptTables(db:Awaited<ReturnType<typeof workflowFixture>>['db']){
  await db.exec(`CREATE TABLE structured_resource_operations(resource_id TEXT,conversation_id TEXT,submission_id TEXT,result_json TEXT);
CREATE TABLE structured_resource_drafts(resource_id TEXT,creator_conversation_id TEXT);
CREATE TABLE structured_resource_creations(resource_id TEXT,creator_conversation_id TEXT);
CREATE TABLE structured_resource_receipts(resource_id TEXT,conversation_id TEXT,submission_id TEXT,revision INTEGER,operation TEXT);
CREATE TABLE structured_resource_revisions(resource_id TEXT,revision INTEGER,content_json TEXT);
INSERT INTO structured_resource_operations VALUES('target','conversation','request','{"status":"applied"}');
INSERT INTO structured_resource_receipts VALUES('target','conversation','request',1,'write');`);
  await db.run('INSERT INTO structured_resource_revisions VALUES(?,?,?)',['target',1n,`{"revision":${revision}}`]);
}
test('completion receipt unwraps present JSON null, rejects absent receipts, and preserves required template options',async t=>{
  const f=await workflowFixture(t);await receiptTables(f.db);const facts=new StructuredGenerationFacts(f.db,f.store);
  t.mock.method(facts,'templateContent',async()=>({some:null}));t.mock.method(facts,'templateHasDraft',async()=>false);
  assert.deepEqual(await facts.completionReceipt('target','template','conversation','request'),[{revision},{kind:'required',content:{some:null}}]);
  await f.db.run("update structured_resource_revisions set content_json='null'");assert.deepEqual(await facts.completionReceipt('target',null,'conversation','request'),[null,{kind:'notRequired'}]);
  await f.db.run('DELETE FROM structured_resource_receipts');await assert.rejects(facts.completionReceipt('target',null,'conversation','request'),/尚未成功写入/u);
});
test('empty context decoration rebuilds a readonly provider input without changing its owner',()=>{
  const original:ProviderInput=Object.freeze({auditText:'old',systemText:null,messages:Object.freeze([])});
  const result=decorateSubmission(original,{...submission,context:[]},'original system');assert.deepEqual(original,{auditText:'old',systemText:null,messages:[]});assert.equal(result.systemText,'original system');assert.equal(result.auditText,submission.text);
});
