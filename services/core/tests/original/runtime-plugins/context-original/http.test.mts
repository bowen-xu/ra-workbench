/** All six original metadata_http/tests.rs synthetic raw-HTTP/proxy cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {MetadataHttp} from '../../../../src/runtime-plugins/metadata-http.mts';
import {timeout} from '../../ai/provider-original/fixture.mts';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {DoiHttpBodyV1,DoiHttpErrorV1} from '@research-assistant/workbench-backend-sdk/doi-metadata';
const WAIT = 15000;
/** Future execution must place both listener and every client/child outside the
 * sandbox in the same network namespace, as required by AGENTS.md. */
async function server(response: Buffer) {
  const received = Promise.withResolvers<string>(), listener = createServer(socket => {
    void (async () => {
      const request: number[] = []; let complete = false;
      for await (const chunk of socket.iterator({destroyOnReturn: false})) {
        for (const byte of chunk) {request.push(byte); if (Buffer.from(request).subarray(-4).equals(Buffer.from('\r\n\r\n'))) {complete = true; break;} assert.ok(request.length < 8192);}
        if (complete) break;
      }
      await new Promise<void>((resolve, reject) => {
        const failed = (error: Error) => reject(error); socket.once('error', failed);
        socket.end(response, () => {socket.off('error', failed); resolve();});
      });
      received.resolve(new TextDecoder('utf8', {fatal:true}).decode(Uint8Array.from(request))); listener.close();
    })().catch(error => {received.reject(error); socket.destroy(); listener.close();});
  });
  await new Promise<void>((resolve, reject) => {listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve);});
  const address = listener.address(); assert.ok(address !== null && typeof address === 'object'); return {url:new URL(`http://127.0.0.1:${address.port}/fixture`), task:timeout(WAIT, received.promise), listener};
}
async function read(response: string, limit: number): Promise<SerdeResult<DoiHttpBodyV1,DoiHttpErrorV1>> {
  const fixture = await server(Buffer.from(response,'latin1')); await using http = MetadataHttp.new(); const result = await timeout(WAIT,http.get(fixture.url,'application/json',limit)); await fixture.task; return result;
}
function ok(result: SerdeResult<DoiHttpBodyV1,DoiHttpErrorV1>): DoiHttpBodyV1 {assert.ok('Ok' in result); return result.Ok;}
function error(result: SerdeResult<DoiHttpBodyV1,DoiHttpErrorV1>): DoiHttpErrorV1 {assert.ok('Err' in result); return result.Err;}
test('retains_original_get_headers_content_type_and_body', async () => {
  const f = await server(Buffer.from('HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}')); await using http = MetadataHttp.new(); const result = ok(await http.get(f.url,'application/json',2)), request = await f.task;
  assert.ok(request.startsWith('GET /fixture HTTP/1.1\r\n')); const headers = request.toLowerCase(); assert.ok(headers.includes('accept: application/json\r\n')); assert.ok(headers.includes('user-agent: researchassistant/0.1 (local desktop research tool)\r\n'));
  assert.equal(result.body,'{}'); assert.equal(result.contentType,'application/json; charset=UTF-8'); assert.equal(result.finalHttps,false);
});
test('not_found_and_http_status_precede_length_or_body_failures', async () => {
  assert.deepEqual(error(await read('HTTP/1.1 404 Not Found\r\nContent-Length: 999\r\nConnection: close\r\n\r\n',1)),{kind:'notFound'});
  const actual = error(await read('HTTP/1.1 503 Unavailable\r\nContent-Length: 999\r\nConnection: close\r\n\r\n',1)); assert.ok(actual.kind==='status' && actual.status===503 && actual.cause.includes('503'));
});
test('declared_and_actual_length_limits_keep_the_original_order', async () => {
  assert.deepEqual(error(await read('HTTP/1.1 200 OK\r\nContent-Length: 999\r\nConnection: close\r\n\r\n',1)),{kind:'tooLarge',status:200});
  assert.deepEqual(error(await read('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n3\r\nabc\r\n0\r\n\r\n',2)),{kind:'tooLarge',status:200});
});
test('truncated_body_precedes_utf8_and_invalid_utf8_is_not_replaced', async () => {
  const truncated = error(await read('HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: close\r\n\r\n\xff',20)); assert.ok(truncated.kind==='read' && truncated.status===200 && truncated.cause!=='');
  const invalid = error(await read('HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\n\xff',20)); assert.ok(invalid.kind==='utf8' && invalid.status===200 && invalid.cause.includes('invalid utf-8'));
});
test('unredirected_3xx_is_accepted_and_invalid_content_type_becomes_empty', async () => {
  const result=ok(await read('HTTP/1.1 302 Found\r\nContent-Type: \xff\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}',2)); assert.equal(result.body,'{}'); assert.equal(result.contentType,'');
});
test('inherits_the_owning_process_proxy_environment', async () => {
  const MARKER='RESEARCH_DOI_HTTP_PROXY_TEST_CHILD',TARGET='RESEARCH_DOI_HTTP_PROXY_TEST_TARGET';
  if (process.env[MARKER]!==undefined) {const target=process.env[TARGET]; assert.ok(target); await using http=MetadataHttp.new(); assert.equal(ok(await http.get(new URL(target),'application/json',2)).body,'{}'); return;}
  for(const bypass of [false,true]) {
    const f=await server(Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}')), proxy=bypass?'http://127.0.0.1:9':`http://${f.url.host}`, target=bypass?f.url.href:'http://doi-proxy-fixture.invalid/resolve';
    // Original env_clear: only synthetic settings, never inherited proxy/auth.
    const output=promisify(execFile)(process.execPath,['--test','--test-name-pattern','^inherits_the_owning_process_proxy_environment$',fileURLToPath(import.meta.url)],{env:{[MARKER]:'1',[TARGET]:target,HTTP_PROXY:proxy,NO_PROXY:bypass?'127.0.0.1':''},encoding:'utf8'});
    const [request]=await timeout(WAIT,Promise.all([f.task,output])); assert.ok(request.startsWith(bypass?'GET /fixture HTTP/1.1\r\n':'GET http://doi-proxy-fixture.invalid/resolve HTTP/1.1\r\n'));
  }
});
