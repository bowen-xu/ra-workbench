import {type MutableDto, copyDto} from '../../serde-value.mts';
/** Complete original ignored tool_smoke.rs two-call checkpoint acceptance. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFile, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ModelError, ResponseAssembler, type ModelRequest, type ModelCapabilities, parseToolCall} from '@research-assistant/agent-core/model';
import {ResponsesContinuation} from '../../../../src/agent/model/responses-continuation.mts';
import type {ResponsesTransport} from '../../../../src/agent/model/responses-transport.mts';
import {nextRequestId, PROFILE_OWNER, developmentBridge, chatgptTransport, timeout} from './fixture.mts';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
const reason = 'two real model calls; requires explicit opt-in and closed development application';
test('authenticated_chatgpt_tool_roundtrip_restores_checkpoint', {skip: reason}, () => runRoundtrip(null));
test('authenticated_chatgpt_medium_tool_roundtrip_restores_checkpoint', {skip: reason}, () => runRoundtrip('medium'));
async function runRoundtrip(effort: string | null): Promise<void> {
  const owner = await PROFILE_OWNER.acquire(); try {await using f = await developmentBridge();
    try {await timeout(150000, roundtrip(f.bridge, f.work, effort));} finally {await f.bridge.stop();} assert.equal(nextRequestId(f.bridge), 4n);
  } finally {owner.release();}
}
function transport(bridge: CodexAppServerManager, state: ResponsesContinuation, effort: string | null): ResponsesTransport {
  return chatgptTransport(bridge, state, {vision: false, tools: true, parallelTools: false, reasoningEfforts: effort === null ? [] : [effort]});
}
async function response(transport: ResponsesTransport, request: ModelRequest) {
  const assembler = new ResponseAssembler({textBytes: 8192n, argumentBytes: 1024n, toolCalls: 1n}).withRequestedModel(request.model), stream = await transport.start(request);
  try {for (;;) {const event = await stream.next(); if (event === null) break; assembler.push(event);}} finally {await stream[Symbol.asyncDispose]();}
  return assembler.finish();
}
async function roundtrip(bridge: CodexAppServerManager, directory: string, effort: string | null): Promise<void> {
  const model = {providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null}, scope = randomUUID(), state = new ResponsesContinuation(scope, structuredClone(model), 1024n * 1024n);
  const request: MutableDto<ModelRequest> = copyDto<ModelRequest>({capturedHistory: null, requestId: randomUUID(), model: structuredClone(model),
    messages: [{kind: 'user', sourceItemId: null, content: [{kind: 'text', text: 'Synthetic tool test: call synthetic_lookup exactly once with empty arguments. After its result, reply with only the returned code. Do not guess the code or call again.'}]}],
    tools: [{namespace: null, name: 'synthetic_lookup', description: 'Returns a synthetic verification code; no files, network or user data.', parameters: {type: 'object', properties: {}, additionalProperties: false}}],
    maxOutputTokens: 256, parallelToolCalls: false, reasoningEffort: effort});
  const first = await response(transport(bridge, state, effort), structuredClone(request));
  if (first.toolCalls.length !== 1 || first.toolCalls[0]?.name !== 'synthetic_lookup') throw new ModelError('InvalidStream');
  const call = parseToolCall(first.toolCalls[0]); assert.deepEqual(call.arguments, {});
  const code = randomUUID().replaceAll('-', '');
  request.messages.push({kind: 'assistant', phase: null, content: first.text === '' ? [] : [{kind: 'text', text: first.text}], toolCalls: [call]});
  request.messages.push({kind: 'toolResult', callId: first.toolCalls[0].callId, content: code, isError: false});
  const path = join(directory, 'synthetic-continuation.json'); await writeFile(path, state.encodeCheckpoint());
  const encoded = await readFile(path, 'utf8'), restored = ResponsesContinuation.restore(scope, model, 1024n * 1024n, encoded);
  request.requestId = randomUUID(); const expectedRequest = request.requestId, second = await response(transport(bridge, restored, effort), request);
  if (second.toolCalls.length !== 0 || !second.text.includes(code) || restored.savedRequestId() !== expectedRequest) throw new ModelError('InvalidStream');
}
