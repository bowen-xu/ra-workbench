/** An explicitly selected development server never widens renderer IPC origin. */
export function developmentRendererOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) throw new Error('DESKTOP_DEV_SERVER_INVALID');
  return url.origin;
}

/** Development documents are served by Vite, while the renderer keeps the
 * same opaque app origin used by the production bridge. */
export async function developmentRendererDocumentResponse(request: Request, origin: string,
  fetchResource: typeof fetch): Promise<Response> {
  const input = new URL(request.url);
  if (input.protocol !== 'ra-workbench:' || input.hostname !== 'app' || input.port || input.username || input.password) return new Response('DESKTOP_DEV_RENDERER_DENIED', {status: 403});
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('DESKTOP_DEV_METHOD_DENIED', {status: 405});
  const target = new URL(developmentRendererOrigin(origin)); target.pathname = input.pathname; target.search = input.search;
  const response = await fetchResource(target, {method: request.method, redirect: 'error', headers: {accept: request.headers.get('accept') ?? '*/*'}});
  const headers = new Headers(response.headers); headers.set('cache-control', 'no-store'); headers.set('x-content-type-options', 'nosniff');
  return new Response(request.method === 'HEAD' ? null : response.body, {status: response.status, statusText: response.statusText, headers});
}

/** Plugin resources retain the original Core protocol and package checks. */
export async function developmentRendererResponse(request: Request, origin: string,
  fetchResource: typeof fetch): Promise<Response | undefined> {
  const input = new URL(request.url);
  if (input.protocol !== 'ra-workbench-core:' || input.hostname !== 'localhost' || input.port || input.username || input.password) return new Response('DESKTOP_DEV_RESOURCE_DENIED', {status: 403});
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('DESKTOP_DEV_METHOD_DENIED', {status: 405});
  if (input.pathname === '/plugins' || input.pathname.startsWith('/plugins/')
    || input.pathname === '/plugin-cache' || input.pathname.startsWith('/plugin-cache/')) return;
  const target = new URL(developmentRendererOrigin(origin)); target.pathname = input.pathname; target.search = input.search;
  const response = await fetchResource(target, {method: request.method, redirect: 'error',
    headers: {accept: request.headers.get('accept') ?? '*/*'}});
  const headers = new Headers(response.headers); headers.set('cache-control', 'no-store');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(request.method === 'HEAD' ? null : response.body, {status: response.status, statusText: response.statusText, headers});
}
