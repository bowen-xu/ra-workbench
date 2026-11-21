/** Original opt-in authenticated_smoke.rs helpers; importing performs no I/O. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {execFileSync} from 'node:child_process';
import {mkdtemp, stat, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ModelError, type ContentPart, type ModelCapabilities, type ModelStream} from '@research-assistant/agent-core/model';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AgentChatGptAuthentication} from '../../../../src/agent/authentication/index.mts';
import {ResponsesTransport, ResponsesReceiptSink, type ResponsesReceipt} from '../../../../src/agent/model/responses-transport.mts';
import {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {AsyncMutex} from '../../../../src/storage/synchronization.mts';
export {timeout} from '../provider-original/fixture.mts';
export const PROFILE_OWNER = new AsyncMutex<void>(undefined);
export const bundledCodexPath = join(testRepositoryRoot(), 'apps/desktop/.generated/codex/codex');
export class ReceiptCounter extends ResponsesReceiptSink {
  count = 0n;
  async prepareInput(_scope: string, _model: ModelIdentity, input: readonly JsonValue[]): Promise<readonly JsonValue[]> {return input;}
  async preserve(_receipt: ResponsesReceipt): Promise<void> {this.count++;}
}
export function bridgeForProfile(home: string, work: string): CodexAppServerManager {
  const manifest: unknown = JSON.parse(readFileSync(join(testRepositoryRoot(), 'package.json'), 'utf8'));
  assert.ok(typeof manifest === 'object' && manifest !== null && 'version' in manifest && typeof manifest.version === 'string');
  return new CodexAppServerManager(bundledCodexPath, home, join(work, 'work'), manifest.version);
}
/** Original same-module cfg(test) access; observe the actual counter under test. */
export function nextRequestId(bridge: CodexAppServerManager): bigint {
  const id: unknown = Reflect.get(bridge, 'nextId'); assert.equal(typeof id, 'bigint');
  assert.ok(typeof id === 'bigint'); return id;
}
export async function processState(bridge: CodexAppServerManager) {
  await using lock = await bridge.processLock.lock(); return {...bridge.process};
}
export function authRequest(bridge: CodexAppServerManager, method: string, params: unknown, milliseconds: number): Promise<unknown> {
  const request: unknown = Reflect.get(bridge, 'request'); assert.ok(typeof request === 'function');
  const result: unknown = Reflect.apply(request, bridge, [method, params, milliseconds]);
  assert.ok(result instanceof Promise); return result;
}
export async function developmentBridge() {
  assert.equal(process.env.RESEARCH_AGENT_CHATGPT_SMOKE, '1', 'set RESEARCH_AGENT_CHATGPT_SMOKE=1 to authorize this synthetic model call');
  let stopped = false;
  try {stopped = execFileSync('/bin/ps', ['-axo', 'pid=,command='], {encoding: 'utf8'}).split('\n').filter(line => line.includes('/Research Assistant Dev.app/Contents/MacOS/research-assistant')).length === 0;} catch {}
  assert.ok(stopped, 'close the dev app; process inspection must succeed'); const userHome = process.env.HOME; assert.ok(userHome, 'HOME is required');
  const home = join(userHome, 'Library/Application Support/com.bowenxu.research-assistant.dev/codex'); assert.ok((await stat(home)).isDirectory(), 'log in using the development application first');
  const work = await mkdtemp(join(tmpdir(), 'authenticated-original-')); return {bridge: bridgeForProfile(home, work), work, async [Symbol.asyncDispose]() {await rm(work, {recursive: true, force: true});}};
}
export function chatgptTransport(bridge: CodexAppServerManager, receipts: ResponsesReceiptSink, capabilities: ModelCapabilities): ResponsesTransport {
  return ResponsesTransport.chatgpt({credential_scope_id: randomUUID(), provider_id: 'openai', timeout: 60000n, service_tier: null, capabilities}, new AgentChatGptAuthentication(bridge), receipts);
}
export async function consumeSynthetic(stream: ModelStream): Promise<void> {
  let started = false, text = false, completed = false;
  try {for (;;) {
    const event = await stream.next(); if (event === null) break;
    switch (event.kind) {
      case 'started': started = true; break;
      case 'textDelta': case 'assistantTextDelta': text ||= event.text.trim() !== ''; break;
      case 'assistantMessageStarted': case 'assistantMessageCompleted': case 'outputOrder': case 'usage': break;
      case 'completed': if (event.reason !== 'stop') throw new ModelError('InvalidStream'); completed = true; break;
      default: throw new ModelError('InvalidStream');
    }
  }} finally {await stream[Symbol.asyncDispose]();}
  if (!started || !text || !completed) throw new ModelError('IncompleteStream');
}
export async function syntheticRequest(bridge: CodexAppServerManager, receipts: ReceiptCounter, content: readonly ContentPart[]): Promise<void> {
  const transport = chatgptTransport(bridge, receipts, {vision: content.some(p => p.kind === 'image'), tools: false, parallelTools: false, reasoningEfforts: []});
  return consumeSynthetic(await transport.start({capturedHistory: null, requestId: randomUUID(), model: {providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null},
    messages: [{kind: 'user', content, sourceItemId: null}], tools: [], maxOutputTokens: 32, parallelToolCalls: false, reasoningEffort: null}));
}
export function syntheticVisionContent(): ContentPart[] {
  const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,120,156,99,248,207,192,240,31,0,5,0,1,255,137,153,61,29,0,0,0,0,73,69,78,68,174,66,96,130]);
  return [{kind: 'text', text: 'A synthetic PNG is attached for transport validation. Reply with only OK.'}, {kind: 'image', mediaType: 'image/png', bytes: png}];
}
