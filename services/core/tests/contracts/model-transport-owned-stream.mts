import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import test from 'node:test';
import {ModelError} from '@research-assistant/agent-core/model';
import {HttpExchange} from '../../src/ai/provider/http-owner.mts';
import {ChatHttpStream} from '../../src/agent/model/chat-transport.mts';
import {ChatDecoder} from '../../src/agent/model/chat-decoder.mts';
import {OwnedHttpResponse, ResponsesHttpStream} from '../../src/agent/model/responses-transport.mts';
import {ResponsesDecoder} from '../../src/agent/model/responses-decoder.mts';
import {SseDecoder} from '../../src/agent/model/sse.mts';

function deferred() {let resolve!: () => void, reject!: (reason: unknown) => void; const promise = new Promise<void>((accept, fail) => {resolve = accept; reject = fail;}); return {promise, resolve, reject};}

function controlledBody() {
  const entered = deferred(), drained = deferred();
  let cancellations = 0;
  const body = new ReadableStream<Uint8Array>({cancel() {cancellations++; entered.resolve(); return drained.promise;}});
  return {response: new Response(body), entered: entered.promise, release: () => drained.resolve(), cancellations: () => cancellations};
}
const modelError = (code: ModelError['code']) => (error: unknown) => error instanceof ModelError && error.code === code;

test('Chat stream concurrent disposal waits for the same actual reader cancellation', {timeout: 5_000}, async () => {
  const fixture = controlledBody(), exchange = new HttpExchange(5_000n), owner = new AbortController();
  const stream = new ChatHttpStream(fixture.response, exchange, owner, new SseDecoder(1_024n), new ChatDecoder('fixture', 128n, 1_024n));
  try {
    const first = stream[Symbol.asyncDispose]();
    await fixture.entered;
    let secondSettled = false;
    const second = stream[Symbol.asyncDispose]().finally(() => {secondSettled = true;});
    await turn();
    assert.equal(secondSettled, false, 'another dispose must join the still-canceling owned reader');
    assert.equal(owner.signal.aborted, true);
    fixture.release();
    await Promise.all([first, second]);
    assert.equal(fixture.cancellations(), 1);
    assert.equal(fixture.response.body?.locked, false);
    assert.equal(stream.reader, null);
  } finally {fixture.release(); await stream[Symbol.asyncDispose]();}
});

test('Owned HTTP response close joins its reader even when another caller is already closing', {timeout: 5_000}, async () => {
  const fixture = controlledBody(), owner = new AbortController();
  const response = new OwnedHttpResponse(fixture.response, new HttpExchange(5_000n), owner);
  const read = response.chunk(null);
  try {
    const first = response.close();
    await fixture.entered;
    const second = response.close();
    assert.equal(first, second, 'the resource owner retains one cleanup promise');
    let settled = false;
    void second.then(() => {settled = true;});
    await turn();
    assert.equal(settled, false);
    assert.equal(owner.signal.aborted, true);
    fixture.release();
    await Promise.all([first, second]);
    assert.equal(await read, null);
    assert.equal(fixture.cancellations(), 1);
    assert.equal(fixture.response.body?.locked, false);
  } finally {fixture.release(); await response.close(); await read;}
});

test('Responses stream concurrent disposal retains ownership until HTTP body cleanup settles', {timeout: 5_000}, async () => {
  const fixture = controlledBody();
  const exchange = new HttpExchange(5_000n), controller = new AbortController();
  // Match execute(): HttpExchange.send is the owner of an unread HTTP body.
  const send = exchange.send(new Request('https://fixture.invalid/'), async () => fixture.response);
  const received = await send.run(controller.signal);
  await send[Symbol.asyncDispose]();
  const response = new OwnedHttpResponse(received, exchange, controller);
  const stream = new ResponsesHttpStream(false, '018d89c5-8d7d-7000-8000-000000000001', response, null, new SseDecoder(1_024n), ResponsesDecoder.newInner('fixture', 1_024n, 128n, null));
  try {
    const first = stream[Symbol.asyncDispose]();
    await fixture.entered;
    let secondSettled = false;
    const second = stream[Symbol.asyncDispose]().finally(() => {secondSettled = true;});
    await turn();
    assert.equal(secondSettled, false);
    fixture.release();
    await Promise.all([first, second]);
    assert.equal(stream.response, null);
    assert.equal(fixture.cancellations(), 1);
  } finally {fixture.release(); await stream[Symbol.asyncDispose]();}
});

// Original responses_transport.rs next(): failed state is checked before lease/read work.
test('Responses stream preserves original failed-stream InvalidStream gate after incomplete EOF', {timeout: 5_000}, async () => {
  const response = new OwnedHttpResponse(new Response(new Uint8Array()), new HttpExchange(5_000n), new AbortController());
  await using stream = new ResponsesHttpStream(false, '018d89c5-8d7d-7000-8000-000000000001', response, null, new SseDecoder(1_024n), ResponsesDecoder.newInner('fixture', 1_024n, 128n, null));
  await assert.rejects(stream.next(), modelError('IncompleteStream'));
  assert.equal(stream.failed, true);
  await assert.rejects(stream.next(), modelError('InvalidStream'));
  assert.equal(stream.response, null);
});

test('retained/discarded validation shares the original schema producer after ESM initialization', async () => {
  const validation = await import('../../src/agent/model/responses-transport/compaction-output/validation.mts');
  const schema = await import('../../src/agent/model/responses-transport/compaction-output/validation/schema.mts');
  assert.equal(validation.ImageDetail, schema.ImageDetail);
  assert.equal(validation.tagged, schema.tagged);
  const retained = {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'body'}], provider_extension: {retained: true}};
  const before = structuredClone(retained);
  assert.equal(validation.valid(retained), true);
  assert.deepEqual(retained, before, 'validation never reserializes away provider extensions');
  assert.equal(validation.valid({type: 'message', role: [], content: []}), false);
  assert.equal(validation.valid({type: 'function_call', name: 'tool', arguments: {}, call_id: 'id'}), false);
  assert.equal(validation.valid({type: 'provider_future_family', extra: true}), true);
  assert.equal(validation.valid({type: 'message', role: 'assistant', content: [], internal_chat_message_metadata_passthrough: []}), false);
});
