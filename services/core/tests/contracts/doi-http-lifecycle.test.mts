import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {createServer} from 'node:http';
import type {Socket} from 'node:net';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {Response} from 'undici';
import {MetadataHttp} from '../../src/runtime-plugins/metadata-http.mts';
import {doiGet} from '../../src/runtime-plugins/literature-trace/service/doi.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';

// Run this file and every local listener/client outside the sandbox together.
async function server(t: TestContext, body: boolean) {
  const entered = Promise.withResolvers<void>(), closed = Promise.withResolvers<void>();
  const sockets = new Set<Socket>(); let requests = 0;
  const listener = createServer((request, response) => {
    requests++; request.socket.once('close', () => closed.resolve());
    if (body) {response.writeHead(200, {'Content-Type': 'text/plain'}); response.write('synthetic prefix');}
    entered.resolve();
  });
  listener.on('connection', socket => {sockets.add(socket); socket.once('close', () => sockets.delete(socket));});
  t.after(async () => {const done = new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve())); for (const socket of sockets) socket.destroy(); await done;});
  await new Promise<void>((resolve, reject) => {listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve);});
  const address = listener.address(); assert.ok(address !== null && typeof address === 'object');
  return {url: new URL(`http://127.0.0.1:${address.port}/synthetic`), entered: entered.promise, closed: closed.promise, requests: () => requests};
}
function bodyRead(t: TestContext): Promise<void> {
  const entered = Promise.withResolvers<void>(), original = Response.prototype.arrayBuffer;
  t.mock.method(Response.prototype, 'arrayBuffer', function(this: Response) {entered.resolve(); return original.call(this);});
  return entered.promise;
}

test('an already cancelled DOI read dispatches no request and releases its signal listener', {timeout: 8000}, async t => {
  const f = await server(t, false), controller = new AbortController(); controller.abort(new Error('synthetic cancellation'));
  await using http = MetadataHttp.new(); const result = await http.get(f.url, 'text/plain', 1024, controller.signal);
  assert.ok('Err' in result); assert.equal(result.Err.kind, 'send'); assert.equal(f.requests(), 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('cancelling a DOI read waiting for headers closes the actual socket and permits client disposal', {timeout: 8000}, async t => {
  const f = await server(t, false), controller = new AbortController();
  await using http = MetadataHttp.new(); const pending = http.get(f.url, 'text/plain', 1024, controller.signal);
  await f.entered; controller.abort(new Error('synthetic cancellation'));
  const result = await pending; assert.ok('Err' in result); assert.equal(result.Err.kind, 'send');
  await f.closed; assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('cancelling during the real body read retains the read status and closes the actual socket', {timeout: 8000}, async t => {
  const f = await server(t, true), reading = bodyRead(t), controller = new AbortController();
  await using http = MetadataHttp.new(); const pending = http.get(f.url, 'text/plain', 1024, controller.signal);
  await reading; controller.abort(new Error('synthetic cancellation'));
  const result = await pending; assert.ok('Err' in result); assert.equal(result.Err.kind, 'read');
  assert.ok(result.Err.kind === 'read'); assert.equal(result.Err.status, 200);
  await f.closed; assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('the actual DOI service stop takes precedence over its interrupted HTTP result', {timeout: 8000}, async t => {
  const f = await server(t, true), reading = bodyRead(t);
  const owner = new LiteratureTraceService(new RuntimePluginCatalog(path.resolve('.tmp/doi-http-lifecycle-unused')));
  await using http = MetadataHttp.new(); const pending = doiGet(owner, http, f.url, 'text/plain', 1024);
  const rejection = assert.rejects(pending, cause => cause instanceof NativeHostError && cause.code === 'plugin_host_stopping');
  await reading; await owner.shutdown(); await rejection; await f.closed;
  assert.equal(getEventListeners(owner.stopped.signal, 'abort').length, 0);
});
