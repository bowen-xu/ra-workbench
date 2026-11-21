/** Complete original ignored compaction.rs provider-only opaque continuation case. */
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {ModelError} from '@research-assistant/agent-core/model';
import {CompactionFailure, prepareCompaction} from '@research-assistant/agent-core/context/compaction-strategy';
import {NativeCompactionPolicy} from '../../../../src/agent/execution-profile.mts';
import {ResponsesContinuation} from '../../../../src/agent/model/responses-continuation.mts';
import {ResponsesV2CompactionStrategy} from '../../../../src/agent/model/responses-transport.mts';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {PROFILE_OWNER, developmentBridge, chatgptTransport, ReceiptCounter, consumeSynthetic, timeout} from './fixture.mts';
const MAX_BYTES = 1024n * 1024n;
test('authenticated_chatgpt_v2_compaction_continues_with_returned_opaque_item', {skip: 'real compaction and model calls; requires explicit opt-in, app-owned login, and closed development application'}, async () => {
  const owner = await PROFILE_OWNER.acquire(); try {await using f = await developmentBridge();
    try {await timeout(180000, compactAndContinue(f.bridge));} finally {await f.bridge.stop();}
  } finally {owner.release();}
});
async function compactAndContinue(bridge: CodexAppServerManager): Promise<void> {
  const model = {providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null}, capabilities = {vision: false, tools: false, parallelTools: false, reasoningEfforts: []};
  const binding = NativeCompactionPolicy.ChatGptResponsesV2.binding(structuredClone(model)), transport = chatgptTransport(bridge, new ReceiptCounter(), capabilities);
  const strategy = new ResponsesV2CompactionStrategy(transport, structuredClone(binding)), operationId = randomUUID();
  const candidate = await prepareCompaction(strategy, {operation_id: operationId, conversation_id: randomUUID(), turn_id: randomUUID(), history_revision: 1n, phase: 'manual', binding,
    source: {capturedHistory: null, requestId: operationId, model: structuredClone(model), messages: [
      {kind: 'system', text: 'Synthetic transport acceptance. No tools.'},
      {kind: 'user', sourceItemId: null, content: [{kind: 'text', text: 'For this synthetic conversation, the fictional sample is called Cedar. This is test data with no research evidence or personal information.'}]}],
      tools: [], maxOutputTokens: 1024, parallelToolCalls: false, reasoningEffort: null}, max_result_bytes: MAX_BYTES});
  if (candidate.output.kind !== 'remote_opaque' || candidate.credential_scope_id === null) throw new CompactionFailure('InvalidOutput');
  // Actual opaque output passes unchanged; no encrypted content is decoded,
  // manufactured, logged or persisted by this original acceptance fixture.
  const continuation = new ResponsesContinuation(randomUUID(), structuredClone(model), MAX_BYTES);
  continuation.bindCompactionSync(candidate.credential_scope_id, model, candidate.output.value, 0n);
  const next = chatgptTransport(bridge, continuation, capabilities);
  try {await consumeSynthetic(await next.start({capturedHistory: null, requestId: randomUUID(), model, messages: [
    {kind: 'system', text: 'Synthetic transport acceptance. Reply briefly.'}, {kind: 'user', sourceItemId: null, content: [{kind: 'text', text: 'Reply with only OK.'}]}],
    tools: [], maxOutputTokens: 32, parallelToolCalls: false, reasoningEffort: null}));}
  catch (error) {if (error instanceof ModelError && error.code === 'InvalidStream') throw new CompactionFailure('InvalidOutput'); throw error;}
}
