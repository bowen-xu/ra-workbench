import assert from 'node:assert/strict';
import {test} from 'node:test';
import {developmentRendererDocumentResponse, developmentRendererOrigin, developmentRendererResponse} from '../src/main/development-renderer.ts';

test('the development server accepts only an explicit loopback HTTP origin', () => {
  assert.equal(developmentRendererOrigin('http://127.0.0.1:5173'), 'http://127.0.0.1:5173');
  for (const value of ['https://127.0.0.1:5173', 'http://localhost:5173', 'http://example.com:5173', 'http://user:password@127.0.0.1:5173', 'http://127.0.0.1:5173/path', 'http://127.0.0.1:5173/?key=value', 'http://127.0.0.1']) assert.throws(() => developmentRendererOrigin(value));
});
test('the renderer protocol proxies Vite documents without widening the app origin', async () => {
  const requests: {url: string; init: RequestInit | undefined}[] = [];
  const fetcher: typeof fetch = async (input, init) => {requests.push({url: String(input), init}); return new Response('<html>ok</html>', {headers: {'content-type': 'text/html'}});};
  const response = await developmentRendererDocumentResponse(new Request('ra-workbench://app/index.html?hmr=1', {headers: {cookie: 'private'}}), 'http://127.0.0.1:5173', fetcher);
  assert.equal(await response.text(), '<html>ok</html>'); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(requests[0]?.url, 'http://127.0.0.1:5173/index.html?hmr=1');
  assert.equal(new Headers(requests[0]?.init?.headers).get('cookie'), null);
  assert.equal((await developmentRendererDocumentResponse(new Request('ra-workbench://other/index.html'), 'http://127.0.0.1:5173', fetcher)).status, 403);
});
test('the proxy preserves Vite query strings without forwarding credentials or redirects', async () => {
  const requests: {url: string; init: RequestInit | undefined}[] = [];
  const fetcher: typeof fetch = async (input, init) => {requests.push({url: String(input), init}); return new Response('export default true', {headers: {'content-type': 'text/javascript'}});};
  const response = await developmentRendererResponse(new Request('ra-workbench-core://localhost/src/file.svg?import&t=1', {headers: {authorization: 'synthetic-secret', cookie: 'synthetic-private'}}), 'http://127.0.0.1:5173', fetcher);
  assert.ok(response); assert.equal(await response.text(), 'export default true'); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(requests[0]?.url, 'http://127.0.0.1:5173/src/file.svg?import&t=1'); assert.equal(requests[0]?.init?.redirect, 'error');
  const headers = new Headers(requests[0]?.init?.headers); assert.equal(headers.get('authorization'), null); assert.equal(headers.get('cookie'), null);
});
test('plugin resources retain the original Core protocol owner and wrong origins or methods cannot proxy', async () => {
  let fetched = 0; const fetcher: typeof fetch = async () => {fetched++; return new Response('unexpected');};
  for (const suffix of ['/plugins', '/plugins/package/entry.js', '/plugin-cache', `/plugin-cache/${'a'.repeat(64)}/${'b'.repeat(64)}`])
    assert.equal(await developmentRendererResponse(new Request('ra-workbench-core://localhost' + suffix), 'http://127.0.0.1:5173', fetcher), undefined);
  assert.equal((await developmentRendererResponse(new Request('ra-workbench-core://other/index.html'), 'http://127.0.0.1:5173', fetcher))?.status, 403);
  assert.equal((await developmentRendererResponse(new Request('ra-workbench-core://localhost/index.html', {method: 'POST'}), 'http://127.0.0.1:5173', fetcher))?.status, 405);
  assert.equal(fetched, 0);
});
