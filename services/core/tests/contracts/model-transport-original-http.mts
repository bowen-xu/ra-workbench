// Run the server and clients together outside the sandbox, as required by AGENTS.md.
import assert from 'node:assert/strict';
import {createServer, type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import test from 'node:test';
import {ModelError, type ModelCapabilities, type ModelRequest, type ModelStream} from '@research-assistant/agent-core/model';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ChatTransport} from '../../src/agent/model/chat-transport.mts';
import {ResponsesTransport, ResponsesReceiptSink, ResponsesHttpStream} from '../../src/agent/model/responses-transport.mts';
import {ResponsesDecoder} from '../../src/agent/model/responses-decoder.mts';
import {SseDecoder} from '../../src/agent/model/sse.mts';

function deferred() {let resolve!: () => void, reject!: (reason: unknown) => void; const promise = new Promise<void>((accept, fail) => {resolve = accept; reject = fail;}); return {promise, resolve, reject};}

const capabilities: ModelCapabilities = {vision: true, tools: true, parallelTools: true, reasoningEfforts: []};
const identity: ModelIdentity = {providerId: 'fixture', modelId: 'chosen', revision: null};
const request = (): ModelRequest => ({requestId: '018d89c5-8d7d-7000-8000-000000000002', model: identity, messages: [{kind: 'user', content: [{kind: 'text', text: 'read'}], sourceItemId: null}], tools: [], maxOutputTokens: 128, parallelToolCalls: false, reasoningEffort: null, capturedHistory: null});
const modelError = (code: ModelError['code']) => (error: unknown) => error instanceof ModelError && error.code === code;
const options = {timeout: 5_000};
class UnusedReceipts extends ResponsesReceiptSink {
  async prepareInput(_scope: string, _model: ModelIdentity, _input: readonly JsonValue[]): Promise<readonly JsonValue[]> {throw new Error('direct execute must not prepare input');}
  async preserve(): Promise<void> {throw new Error('direct execute must not create a receipt');}
}
async function fixture(body: string | null, status = 200, contentType = 'text/event-stream', headers: Record<string, string> = {}) {
  const received = deferred(), closed = deferred();
  const sockets = new Set<Socket>();
  let requests = 0, bytes = 0, response: ServerResponse | undefined;
  const server = createServer((incoming, outgoing) => {
    requests++;
    incoming.socket.once('close', () => closed.resolve());
    incoming.on('data', (chunk: Buffer) => {bytes += chunk.length; if (bytes > 64 * 1_024) incoming.destroy(new Error('bounded request fixture'));});
    incoming.once('end', () => {
      response = outgoing;
      if (body !== null) {outgoing.writeHead(status, {'content-type': contentType, ...headers}); outgoing.flushHeaders(); if (body !== '') outgoing.write(body);}
      received.resolve();
    });
  });
  server.on('connection', socket => {sockets.add(socket); socket.once('close', () => sockets.delete(socket));});
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', () => {server.removeListener('error', reject); resolve();});});
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  return {endpoint: `http://127.0.0.1:${address.port}/stream`, received: received.promise, rejectRequest: (error: unknown) => received.reject(error), closed: closed.promise, requests: () => requests, finish: () => response?.end(), async close() {for (const socket of sockets) socket.destroy(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));}};
}
function chat(endpoint: string, timeout = 5_000n) {return ChatTransport.build({provider_id: 'fixture', request_policy: 'ProviderDefault', base_url: '', timeout, capabilities, output_token_parameter: 'MaxTokens'}, 'Bearer synthetic-fixture', endpoint);}
function responses(endpoint: string) {return ResponsesTransport.build({credential_scope_id: '018d89c5-8d7d-7000-8000-000000000001', provider_id: 'fixture', timeout: 5_000n, service_tier: null, capabilities}, endpoint, 'Platform', {kind: 'Platform', header: 'Bearer synthetic-fixture'}, new UnusedReceipts());}
async function completed(stream: ModelStream) {for (let count = 0; count < 16; count++) {const event = await stream.next(); if (event?.kind === 'completed') return event; if (event === null) break;} throw new Error('missing bounded protocol completion');}

// Original chat_transport/tests.rs::dropping_stream_closes_live_response_without_detached_reader.
test('disposing a live Chat stream closes its actual unfinished HTTP socket', options, async () => {
  const server = await fixture(''), transport = chat(server.endpoint);
  try {const stream = await transport.start(request()); await stream[Symbol.asyncDispose](); await server.closed; assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

// Original chat_transport/tests.rs::cancel_before_headers_releases_pending_request.
test('canceling Chat before headers aborts and joins the actual pending HTTP request', options, async () => {
  const server = await fixture(null), transport = chat(server.endpoint), controller = new AbortController();
  try {const pending = transport.start(request(), controller.signal); void pending.catch(server.rejectRequest); await server.received; controller.abort(); await assert.rejects(pending, modelError('Canceled')); await server.closed; assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

test('canceling a pending Chat read joins its live socket and poisons further stream reads', options, async () => {
  const server = await fixture(''), transport = chat(server.endpoint), controller = new AbortController();
  try {await using stream = await transport.start(request()); const pending = stream.next(controller.signal); controller.abort(); await assert.rejects(pending, modelError('Canceled')); await server.closed; await assert.rejects(stream.next(), modelError('InvalidStream')); assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

test('Chat DONE releases an HTTP body that the server deliberately leaves open', options, async () => {
  const chunk = JSON.stringify({id: 'response', model: 'actual', object: 'chat.completion.chunk', choices: [{index: 0, delta: {content: 'Hello'}, finish_reason: 'stop'}]});
  const server = await fixture(`data: ${chunk}\n\ndata: [DONE]\n\n`), transport = chat(server.endpoint);
  try {await using stream = await transport.start(request()); assert.equal((await completed(stream)).reason, 'stop'); await server.closed; assert.equal(await stream.next(), null); assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

test('canceling Responses before headers aborts and joins the actual pending HTTP request', options, async () => {
  const server = await fixture(null), transport = responses(server.endpoint), controller = new AbortController();
  try {const pending = transport.execute(new Request(server.endpoint, {method: 'POST', body: '{}'}), 5_000n, controller.signal); void pending.catch(server.rejectRequest); await server.received; controller.abort(); await assert.rejects(pending, modelError('Canceled')); await server.closed; assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

test('canceling a pending Responses read joins its actual HTTP owner and retains failed gate', options, async () => {
  const server = await fixture(''), transport = responses(server.endpoint), controller = new AbortController();
  try {const response = await transport.execute(new Request(server.endpoint, {method: 'POST', body: '{}'}), 5_000n); await using stream = new ResponsesHttpStream(false, '018d89c5-8d7d-7000-8000-000000000001', response, null, new SseDecoder(1_024n), ResponsesDecoder.newInner('fixture', 1_024n, 128n, null)); const pending = stream.next(controller.signal); controller.abort(); await assert.rejects(pending, modelError('Canceled')); await server.closed; await assert.rejects(stream.next(), modelError('InvalidStream')); assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

// Original responses_transport/tests.rs::completion_preserves_native_output_and_releases_open_http_body.
test('Responses completion releases a live HTTP body at its protocol terminator', options, async () => {
  const body = [{type: 'response.created', response: {id: 'r1', model: 'fixture-model', headers: {'OpenAI-Model': 'fixture-model'}}}, {type: 'response.completed', response: {id: 'r1', model: 'fixture-model', status: 'completed', output: []}}].map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
  const server = await fixture(body), transport = responses(server.endpoint);
  try {const response = await transport.execute(new Request(server.endpoint, {method: 'POST', body: '{}'}), 5_000n); await using stream = new ResponsesHttpStream(false, '018d89c5-8d7d-7000-8000-000000000001', response, null, new SseDecoder(4_096n), ResponsesDecoder.newInner('fixture', 4_096n, 128n, null)); assert.equal((await completed(stream)).reason, 'stop'); await server.closed; assert.equal(await stream.next(), null); assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

// Original chat_transport/tests.rs::clean_http_eof_without_protocol_done_is_incomplete.
test('clean Chat HTTP EOF without DONE remains incomplete and permanently fails the stream', options, async () => {
  const server = await fixture(''), transport = chat(server.endpoint);
  try {await using stream = await transport.start(request()); server.finish(); await assert.rejects(stream.next(), modelError('IncompleteStream')); await assert.rejects(stream.next(), modelError('InvalidStream'));}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

// Original chat_transport/tests.rs::http_errors_and_redirects_are_not_retried_or_exposed_as_content.
test('Chat HTTP failures preserve status without retry, redirect follow or provider-body exposure', options, async () => {
  const cases: readonly (readonly [number, ModelError['code']])[] = [[401, 'HttpAuthentication'], [429, 'HttpRateLimited'], [503, 'UnexpectedStatus'], [307, 'UnexpectedStatus']];
  for (const [status, code] of cases) {
    const marker = 'fixture-provider-body-must-not-become-content';
    const server = await fixture(marker, status, 'text/plain', {location: '/other'}), transport = chat(server.endpoint);
    try {await assert.rejects(transport.start(request()), (error: unknown) => error instanceof ModelError && error.code === code && error.status === status && !error.message.includes(marker)); await server.closed; assert.equal(server.requests(), 1);}
    finally {await server.close(); await transport[Symbol.asyncDispose]();}
  }
});

// Original chat_transport/tests.rs::non_sse_success_response_is_rejected_before_consuming_content.
test('Chat non-SSE success is rejected and its unfinished body is released', options, async () => {
  const server = await fixture('fixture-body', 200, 'application/json'), transport = chat(server.endpoint);
  try {await assert.rejects(transport.start(request()), modelError('InvalidStream')); await server.closed; assert.equal(server.requests(), 1);}
  finally {await server.close(); await transport[Symbol.asyncDispose]();}
});

test('original whole-response deadlines abort and join live Chat and Responses bodies', options, async () => {
  const chatServer = await fixture(''), chatTransport = chat(chatServer.endpoint, 1_000n);
  try {await using stream = await chatTransport.start(request()); await assert.rejects(stream.next(), modelError('TimedOut')); await chatServer.closed; await assert.rejects(stream.next(), modelError('InvalidStream'));}
  finally {await chatServer.close(); await chatTransport[Symbol.asyncDispose]();}
  const responsesServer = await fixture(''), responsesTransport = responses(responsesServer.endpoint);
  try {const response = await responsesTransport.execute(new Request(responsesServer.endpoint, {method: 'POST', body: '{}'}), 1_000n); await using stream = new ResponsesHttpStream(false, '018d89c5-8d7d-7000-8000-000000000001', response, null, new SseDecoder(1_024n), ResponsesDecoder.newInner('fixture', 1_024n, 128n, null)); await assert.rejects(stream.next(), modelError('TimedOut')); await responsesServer.closed; await assert.rejects(stream.next(), modelError('InvalidStream'));}
  finally {await responsesServer.close(); await responsesTransport[Symbol.asyncDispose]();}
});
