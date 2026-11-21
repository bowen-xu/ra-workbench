import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Entire synthetic owned-turn hook/wire fixture from submissions/tests.rs. */
import assert from 'node:assert/strict';
import {after} from 'node:test';
import {openNoteProjectionRuntime} from '../../../../src/notes/catalog/node-runtime.mts';
import {appendFileSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {SubmissionInput} from '@research-assistant/agent-core/submission';
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import type {PreparedPaperWorkflow} from '../../../../src/ai/generation-hooks.mts';
import type {ProviderInput, VisionGenerationResponse} from '../../../../src/ai/generation-contracts.mts';
import type {PreviewResponsesWire} from '../../../../src/agent/model/responses-transport.mts';
import type {TaskReceipt} from '../../../../src/agent/tasks.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AppStorePorts} from '../../../../src/storage/ports.mts';
import {RuntimeEvents} from '../../../../src/runtime-events.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {source as writingResourceSource} from '../../writing-resources/test-sources.mts';
import {source as contextCatalogSource} from '../../../../src/app/context-catalog.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {json} from '../provider-original/fixture.mts';

export function trace(store: AppStore, stage: string): void {appendFileSync(join(store.contentDirectory(), 'synthetic-hook-trace.txt'), stage + '\n');}
export function stages(store: AppStore): string[] {return readFileSync(join(store.contentDirectory(), 'synthetic-hook-trace.txt'), 'utf8').split('\n').slice(0, -1);}
class Hook implements PreparedPaperWorkflow {
  constructor(readonly store: AppStore, readonly conversation: string, readonly request: string, readonly fail: boolean) {}
  kind(): string {return 'structuredReading';}
  grants(): readonly ContextText[] {return [];}
  promptText(): string {return 'synthetic frozen question';}
  promptUserInput(): readonly UserInput[] {return [];}
  decorate(input: ProviderInput, submission: SubmissionInput): ProviderInput {
    assert.equal(submission.text, this.fail ? 'fail' : 'success'); assert.deepEqual(stages(this.store), ['prepare']);
    trace(this.store, 'decorate'); return {...input, systemText: 'synthetic domain decoration'};
  }
  async complete(store: AppStore, conversation: string, request: string, response: VisionGenerationResponse): Promise<VisionGenerationResponse> {
    assert.deepEqual([conversation, request], [this.conversation, this.request]); assert.deepEqual(stages(store), ['prepare', 'decorate', 'model']);
    assert.equal(response.content, 'synthetic model answer'); trace(store, 'complete');
    if (this.fail) throw new AiError('InvalidInput', 'synthetic completion receipt rejected');
    return {...response, content: 'synthetic domain receipt'};
  }
}
export function prepare(store: AppStore, conversation: string, request: string, frozen: SubmissionInput | null): PreparedPaperWorkflow {
  assert.notEqual(frozen, null, 'the real submission must already be persisted'); trace(store, 'prepare');
  return new Hook(store, conversation, request, requireFixtureValue(frozen).text === 'fail');
}
export class Wire implements PreviewResponsesWire {
  receipt: TaskReceipt | null = null;
  constructor(readonly store: AppStore, readonly sessions: AgentSessionService, readonly conversation: string, readonly turn: string) {}
  async respond(request: Request): Promise<Response> {
    const body = decodeJsonValue(new Uint8Array(await request.arrayBuffer())); assert.ok(json(body).includes('synthetic domain decoration'));
    assert.deepEqual(stages(this.store), ['prepare', 'decorate']); assert.ok(this.sessions.tasks().hasActive(this.conversation));
    const receipt = this.sessions.tasks().findTurnReceipt(this.conversation, this.turn);
    assert.ok(receipt, 'the real session owns this admitted turn'); assert.equal(receipt.isFinished(), false); this.receipt = receipt;
    const history = await this.sessions.readSince(this.conversation, 0n, 100);
    assert.equal(history.items.filter(event => {const value = event.payload(); return value.type === 'turnStarted' && value.turnId === this.turn;}).length, 1);
    assert.ok(!history.items.some(event => event.payload().type === 'turnFinished')); trace(this.store, 'model');
    const frames = [
      {type: 'response.created', response: {id: 'synthetic-response'}},
      {type: 'response.output_item.added', item: {type: 'message', id: 'synthetic-message', role: 'assistant', phase: 'final_answer', content: []}},
      {type: 'response.output_text.delta', item_id: 'synthetic-message', delta: 'synthetic model answer'},
      {type: 'response.output_item.done', item: {type: 'message', id: 'synthetic-message', role: 'assistant', phase: 'final_answer', content: [{type: 'output_text', text: 'synthetic model answer'}]}},
      {type: 'response.completed', response: {id: 'synthetic-response', end_turn: true}},
    ];
    return new Response(frames.map(frame => `data: ${json(frame)}\n\n`).join(''), {status: 200, headers: {'content-type': 'text/event-stream'}});
  }
}
export async function store(root: string): Promise<AppStore> {
  const runtime=await openNoteProjectionRuntime();
  try {const opened=await AppStore.openWithPaths({dataDirectory: root, agentConfigurationDirectory: join(root, 'configuration')}, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {
    noteProjectionRuntime:runtime, nativeNoteTrace: null, writingContextSource: null, writingResourceSource: writingResourceSource(), paperMetadataSource: null,
    retrievalTraceSource: null, retrievalPreviewSource: null, semanticIndexSource: null, paperPortraitSource: null,
    contextCatalogSource: contextCatalogSource(), generationPolicySource: null, paperGenerationSource: null, paperReadingSource: null,
    paperAnalysisSource: null, candidateRecoverySource: null, writingCompileFeedbackSource: null,
    ...(process.platform === 'win32' ? {} : {writingWorkspaceSource: null}),
    ...(process.platform === 'darwin' ? {writingWorkspaceCompileSource: null} : {}),
  }));
  after(async()=>{await opened.sharedAgentConnection().close();runtime.close();});return opened;
  }catch(cause){runtime.close();throw cause;}
}
