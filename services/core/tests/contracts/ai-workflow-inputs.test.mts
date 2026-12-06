import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import type {SubmissionInput, ContextText} from '@research-assistant/agent-core/submission';
import {defineSerde, type SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {decodePayload, encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {TaskPromptInputV1Serde, PaperTaskPromptSerde, type PaperTaskPrompt} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import {CompletionProjectionV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/submission';
import {AnalysisWorkflowErrorSerde, type AnalysisWorkflowError} from '@research-assistant/workbench-backend-sdk/analysis-workflow';
import {AiError, AiCommandError} from '../../src/ai/error.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import {DoclingExecution} from '../../src/ai/docling-execution.mts';
import {NativeDoclingHost} from '../../src/ai/docling-execution/native.mts';
import type {DoclingPaperOverviewDraft} from '../../src/ai/paper-analysis-contracts.mts';
import type {StoredImageAsset} from '../../src/ai/reading-contracts.mts';
import type {AiRun, AiTaskSpecDraft} from '../../src/ai/model.mts';
import type {ProviderInput, VisionGenerationResponse} from '../../src/ai/generation-contracts.mts';
import {StructuredGenerationFacts, decorateSubmission} from '../../src/ai/structured-generation-support.mts';
import {prepare} from '../../src/ai/paper-reading-shared-transport/workflow.mts';
import {ContextSourceProviders} from '../../src/agent/context-session/source-providers.mts';
import {workflowFixture, workflowReply, workflowRequest, rejected, profile} from './analysis-workflow-test-fixture.mts';

const revision = 9007199254740993n;
const draft: DoclingPaperOverviewDraft = {paperId:'paper',attachmentIds:[],contextSnapshotId:null,overviewProfileSelectionRevision:revision,paperTemplateRef:null,modelSelection:null,imageAssets:[],sharedConversationId:null,sharedRequestId:null};
const promptResult = defineSerde<SerdeResult<PaperTaskPrompt,AnalysisWorkflowError>>({kind:'enum',variants:[{name:'Ok',shape:{kind:'ref',resolve:()=>PaperTaskPromptSerde.shape}},{name:'Err',shape:{kind:'ref',resolve:()=>AnalysisWorkflowErrorSerde.shape}}]});
function docling(f: Awaited<ReturnType<typeof workflowFixture>>) {
  // Model execution is unreachable in these preparation rejections; no model or credential is loaded.
  const execution:unknown=Object.create(DoclingExecution.prototype);assert.ok(execution instanceof DoclingExecution);
  return new NativeDoclingHost(f.store,JsonCredentialStore.fromPath(f.directory+'/never-read.json'),execution,f.owner,f.key);
}
for(const mode of ['rejected','allowed','transport'] as const)test(`Docling start uses the SDK validation decision: ${mode}`,async t=>{
  const f=await workflowFixture(t),stop=new AiError('InvalidInput','synthetic context source unavailable');let reads=0;
  t.mock.method(f.owner,'prepareDoclingContext',async()=>{reads++;throw stop;});
  f.respond(async input=>{assert.equal(f.held(),0);assert.deepEqual(workflowRequest(input),{kind:'validateDoclingStart',revision,hasTemplate:false});if(mode==='transport')throw f.host.error('synthetic_transport','safe transport failure');return workflowReply(input,{kind:'validated',rejection:mode==='allowed'?null:{kind:'invalidInput',message:'synthetic original rejection'}});});
  const error=await rejected(()=>docling(f).prepare(draft));assert.ok(error instanceof AiCommandError);
  assert.equal(reads,mode==='allowed'?1:0);assert.equal(f.calls.length,1);
  if(mode==='rejected'){assert.equal(error.code(),'invalid_input');assert.match(error.message,/synthetic original rejection/u);assert.match(error.message,/request=1/u);}
  if(mode==='transport'){assert.equal(error.code(),'synthetic_transport');assert.match(error.message,/synthetic_transport/u);assert.match(error.message,/request=1/u);}
});

test('Docling source validation preserves exact picture counts and rejects before task admission',async t=>{
  const f=await workflowFixture(t);
  t.mock.method(f.owner,'loadDoclingSnapshot',async()=>[{session:null,attachmentStatuses:[],contextItems:[],imageRequests:[],textItemCount:0n,tableItemCount:0n,pictureItemCount:revision,model:null},{schemaVersion:1,paperId:'paper',snapshotId:'snapshot',contextHash:'hash'},new Map<string,StoredImageAsset>()] as const);
  f.respond(async input=>{assert.equal(f.held(),0);const request=workflowRequest(input);if(request.kind==='validateDoclingStart')return workflowReply(input,{kind:'validated',rejection:null});assert.deepEqual(request,{kind:'validateDoclingSources',statuses:[],pictureCount:revision});return workflowReply(input,{kind:'validated',rejection:{kind:'invalidInput',message:'synthetic source rejection'}});});
  const error=await rejected(()=>docling(f).prepare({...draft,contextSnapshotId:'snapshot'}));assert.ok(error instanceof AiCommandError);assert.equal(error.code(),'invalid_input');assert.match(error.message,/synthetic source rejection/u);assert.match(error.message,/request=2/u);assert.equal(f.calls.length,2);
});

for(const requiresCloudConsent of [false,true])test(`Docling confirms the preview on an owned task copy, cloud=${requiresCloudConsent}`,async t=>{
  const f=await workflowFixture(t),task:AiTaskSpecDraft=Object.freeze({taskKind:'paper_overview',providerId:'synthetic',modelSelection:null,userGoal:'',pipelineVersion:'',promptVersion:'',outputSchemaVersion:1n,maxInputTokens:1n,maxOutputTokens:1n,timeoutMs:1n,scopeItems:[],overviewFields:[],overviewProfileSelectionRevision:revision,paperTemplateRef:null,suggestionCandidateKind:null,matrixSynthesisContext:null,baseCandidateId:null,baseCandidateRevision:null,confirmedScopeHash:null,cloudConsentVersion:'prior-consent'});
  t.mock.method(f.owner,'loadDoclingSnapshot',async()=>[{session:null,attachmentStatuses:[],contextItems:[],imageRequests:[],textItemCount:0n,tableItemCount:0n,pictureItemCount:0n,model:null},{schemaVersion:1,paperId:'paper',snapshotId:'snapshot',contextHash:'hash'},new Map<string,StoredImageAsset>()] as const);
  f.respond(async input=>workflowReply(input,{kind:'validated',rejection:null}));t.mock.method(f.owner,'buildAnalysisOverviewTask',async()=>task);
  t.mock.method(f.owner,'previewAnalysisOverview',async(...[_store,_credentials,key,input]:Parameters<typeof f.owner.previewAnalysisOverview>)=>{assert.equal(key,f.key);assert.equal(input,task);return {taskKind:task.taskKind,providerId:'synthetic',modelId:'synthetic',reasoningEffort:null,isCloud:requiresCloudConsent,scopeHash:'preview-scope',inputItemCount:0n,scopeItems:[],requiresCloudConsent,evidencePreview:[],overviewProfile:null,suggestionCandidateKind:null,matrixSynthesisContext:null};});
  let admissions=0;t.mock.method(f.owner,'admitAnalysisOverview',async(...[_store,_credentials,key,input,shared]:Parameters<typeof f.owner.admitAnalysisOverview>)=>{admissions++;assert.equal(key,f.key);assert.equal(shared,null);assert.notEqual(input,task);assert.deepEqual(input,{...task,confirmedScopeHash:'preview-scope',cloudConsentVersion:requiresCloudConsent?'ai-cloud-consent-v1':'prior-consent'});throw new AiError('InvalidInput','synthetic stop before run insert');});
  const error=await rejected(()=>docling(f).prepare({...draft,contextSnapshotId:'snapshot'}));assert.ok(error instanceof AiCommandError);assert.equal(error.code(),'invalid_input');assert.equal(admissions,1);assert.equal(task.confirmedScopeHash,null);assert.equal(task.cloudConsentVersion,'prior-consent');assert.equal(f.calls.length,2);
});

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
test('shared workflow observes dynamic groups outside the connection and skips frozen input',async t=>{
  const f=await reading(t),conversation='11111111-1111-4111-8111-111111111111',paper='22222222-2222-4222-8222-222222222222';
  const resource={kind:'paperGroup',resourceId:paper,parts:[],newMemberAccess:'readOnly',groupAccess:'readOnly'};
  await f.db.exec('CREATE TABLE agent_conversations(id TEXT,archived INTEGER); CREATE TABLE agent_context_configurations(conversation_id TEXT,revision INTEGER,state_json TEXT);');
  await f.db.run('INSERT INTO agent_conversations VALUES(?,0)',[conversation]);
  await f.db.run('INSERT INTO agent_context_configurations VALUES(?,1,?)',[conversation,JSON.stringify({schemaVersion:1,persistent:[{label:'Paper',resource}],temporary:[]})]);
  let questions=0,forwarded=0;
  const providers=ContextSourceProviders.new([{pluginId:'sample-provider',packageKey:'a'.repeat(64),contextSources:[{kind:'paperGroup',inventory:'inventory',inventoryCapability:'sample.inventory'}]}],async input=>{
    assert.equal(f.held(),0);questions++;assert.deepEqual(input.question,{question:'inventory',kind:'paperGroup',resourceId:paper});return {kind:'paperGroup',resourceId:paper,members:[{id:'pdf',label:'Synthetic PDF'}]};
  }).providers;assert.ok(providers);
  t.mock.method(StructuredGenerationFacts.prototype,'grants',async(...args:Parameters<StructuredGenerationFacts['grants']>)=>{assert.equal(f.held(),1);const observed=args[5];assert.ok(observed&&!('failure' in observed));assert.deepEqual([...observed.inventories!.values()],[[{id:'pdf',label:'Synthetic PDF'}]]);forwarded++;return [grant];});
  f.respond(async input=>{const request=workflowRequest(input);if(request.kind==='submissionScope')return workflowReply(input,scope());return workflowReply(input,{kind:'prompt',resultCborBase64:encodePayload({Ok:{text:'rendered',userInput:submission.userInput}},promptResult)});});
  const store=f.store.withContextSourceProviders(providers);
  assert.ok(await prepare(store,conversation,'request',null));assert.equal(questions,1);assert.equal(forwarded,1);
  assert.ok(await prepare(store,conversation,'request',submission));assert.equal(questions,1);assert.equal(forwarded,1);assert.equal(f.held(),0);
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
