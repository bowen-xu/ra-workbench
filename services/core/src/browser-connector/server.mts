// HTTP/1.1 loopback transport: retained connection/import permits, strict headers, and bounded bodies.
import {createServer, STATUS_CODES, type IncomingMessage, type ServerResponse} from 'node:http';
import type {Server as NetServer, Socket} from 'node:net';
import {timingSafeEqual} from 'node:crypto';
import {encodeCanonicalJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Shared} from './index.mts';
import {CaptureRequest} from './request.mts';
import * as protocol from './protocol.mts';

const {API_VERSION, INSTANCE_HEADER, TOKEN_HEADER, MAX_JSON_BYTES, MAX_PDF_BYTES} = protocol;
export const MAX_CONCURRENT_CONNECTIONS = 16;

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

/** Accepted socket and detached import each own a reference; neither can release the other's slot. */
export class ConnectionPermit {
  private owners = 1;
  constructor(private readonly releaseSlot: () => void) {}
  retain() {
    this.owners++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }
  release() {
    if (--this.owners === 0) this.releaseSlot();
  }
}

export async function run(listener: NetServer, shared: Shared, stopped: Promise<void>) {
  const sockets = new Set<Socket>();
  let used = 0;
  const http = createServer({
    maxHeaderSize: 32768,
    headersTimeout: 5000,
    requestTimeout: 0,
    connectionsCheckingInterval: 1000,
    highWaterMark: 32768,
  }, (request, response) => {
    const permit = (request.socket as Socket & {permit: ConnectionPermit}).permit;
    void serve(request, shared, permit).then(
      result => send(response, result),
      () => send(response, error(500, 'request_rejected', 'Internal Server Error')),
    );
  });
  http.keepAliveTimeout = 0;
  http.maxRequestsPerSocket = 1;
  http.maxHeadersCount = 32;
  http.on('clientError', (_cause, socket) => socket.destroy());
  let failed!: (value: void) => void;
  const failure = new Promise<void>(resolve => { failed = resolve; });
  listener.on('error', () => failed());
  listener.on('connection', socket => {
    const peer = socket.remoteAddress;
    if (
      (peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1')
      || used >= MAX_CONCURRENT_CONNECTIONS
    ) {
      socket.destroy();
      return;
    }
    used++;
    const permit = new ConnectionPermit(() => { used--; });
    (socket as Socket & {permit: ConnectionPermit}).permit = permit;
    sockets.add(socket);
    const deadline = setTimeout(() => socket.destroy(), 120000);
    socket.once('close', () => {
      clearTimeout(deadline);
      sockets.delete(socket);
      permit.release();
    });
    http.emit('connection', socket);
  });
  await Promise.race([stopped, failure]);
  shared.active = false;
  listener.close();
  for (const socket of sockets) socket.destroy();
  await Promise.all([...sockets].map(socket => new Promise<void>(resolve => {
    if (socket.destroyed && socket.closed) resolve();
    else socket.once('close', resolve);
  })));
}

function send(response: ServerResponse, value: HttpResponse) {
  if (response.destroyed) return;
  response.writeHead(value.status, value.headers);
  response.end(value.body);
}

export async function serve(request: IncomingMessage, shared: Shared, permit: ConnectionPermit) {
  const origin = protocol.first(protocol.headersOf(request), 'origin');
  let response: HttpResponse;
  try {
    response = await handle(request, shared, permit);
  } catch (status) {
    const code = typeof status === 'number' ? status : 500;
    response = error(code, 'request_rejected', STATUS_CODES[code] ?? 'Request rejected');
  }
  response.headers[INSTANCE_HEADER] = shared.instanceId;
  return withOrigin(response, origin);
}

async function body(request: IncomingMessage, maximum: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let count = 0;
    const timer = setTimeout(() => finish(408), 60000);
    function cleanup() {
      clearTimeout(timer);
      request.off('data', data);
      request.off('end', end);
      request.off('error', failed);
      request.off('aborted', failed);
    }
    function finish(error_: number) {
      cleanup();
      request.pause();
      reject(error_);
    }
    function data(chunk: Buffer) {
      count += chunk.length;
      if (count > maximum) {
        finish(413);
        return;
      }
      chunks.push(chunk);
    }
    function end() {
      cleanup();
      resolve(Buffer.concat(chunks, count));
    }
    function failed() {
      finish(413);
    }
    request.on('data', data);
    request.once('end', end);
    request.once('error', failed);
    request.once('aborted', failed);
  });
}

async function queryPluginPing(shared: Shared, permit: ConnectionPermit): Promise<JsonValue | undefined> {
  return spawnImport(permit, async () => {
    const result = await shared.identity.withScope(async scope => {
      if (!shared.active) return undefined;
      try {
        return await shared.capture(shared.store, scope, new CaptureRequest('ping', null, null, null, Buffer.alloc(0)));
      } catch {
        return undefined;
      }
    });
    return result ?? undefined;
  });
}

export async function handle(request: IncomingMessage, shared: Shared, permit: ConnectionPermit) {
  const headers = protocol.headersOf(request);
  const origin = protocol.first(headers, 'origin');
  if (request.rawHeaders.length / 2 > 32) throw 400;
  if (request.method === 'OPTIONS') return preflight(request, shared.host);
  protocol.validateHeaders(headers, shared.host);
  if (!shared.active) throw 503;

  const uri = request.url ?? '';
  const queryIndex = uri.indexOf('?');
  const path = queryIndex < 0 ? uri : uri.slice(0, queryIndex);
  const query = queryIndex < 0 ? null : uri.slice(queryIndex + 1);
  if (!path.startsWith('/connector/')) throw 404;
  const route = path.slice('/connector/'.length);

  if (route === 'ping') {
    if (request.method !== 'GET' && request.method !== 'POST') throw 405;
    const pluginPing = await queryPluginPing(shared, permit);
    if (!shared.active) throw 503;
    return withOrigin(jsonResponse(200, protocol.ping(shared, pluginPing), shared.version), origin);
  }

  if (protocol.values(headers, INSTANCE_HEADER).length !== 1 || protocol.first(headers, INSTANCE_HEADER) !== shared.instanceId) {
    throw 409;
  }
  if (protocol.values(headers, TOKEN_HEADER).length !== 1) throw 401;
  const token = protocol.first(headers, TOKEN_HEADER);
  if (token === undefined || Buffer.byteLength(token) !== 64 || !timingSafeEqual(Buffer.from(shared.connectionToken), Buffer.from(token))) {
    throw 401;
  }

  const binary = protocol.isBinaryRoute(route);
  if (request.method !== 'POST' && !(request.method === 'GET' && protocol.isGetAllowedRoute(route))) {
    throw 405;
  }
  const session = binary ? protocol.sessionId(query) : null;
  const metadata = binary ? protocol.attachmentMetadata(headers) : null;

  const maximum = binary ? MAX_PDF_BYTES : MAX_JSON_BYTES;
  const length = protocol.first(headers, 'content-length');
  if (length !== undefined && /^\+?\d+$/u.test(length) && BigInt(length) > BigInt(maximum)) throw 413;
  const bytes = await body(request, maximum);
  let payload: JsonValue = null;
  if (!binary && bytes.length) {
    try {
      payload = decodeJsonValue(bytes);
    } catch {
      throw 400;
    }
  }

  return withOrigin(await spawnImport(permit, async () => {
    const response = await shared.identity.withScope(async scope => {
      if (!shared.active) return error(503, 'stopping', 'Application is stopping', shared.version);
      try {
        const value = await shared.capture(
          shared.store,
          scope,
          new CaptureRequest(route, payload, session, metadata, bytes),
        );
        const kind = protocol.captureEventKind(route);
        if (kind !== null && shared.app !== null) {
          try {
            await shared.app.emit('research-assistant:browser-capture', {kind});
          } catch {}
        }
        const status = protocol.isCreatedStatusRoute(route) ? 201 : 200;
        return jsonResponse(status, value, shared.version);
      } catch (cause) {
        if (cause !== null && typeof cause === 'object' && 'status' in cause && 'response' in cause) {
          const failure = cause as {status(): number; response(): JsonValue};
          const status = failure.status();
          return jsonResponse(Number.isInteger(status) && status >= 100 && status <= 999 ? status : 500, failure.response(), shared.version);
        }
        throw cause;
      }
    });
    return response ?? error(401, 'unavailable', 'Receiver identity is unavailable', shared.version);
  }), origin);
}

export async function spawnImport<T>(permit: ConnectionPermit, operation: () => Promise<T> | T) {
  const release = permit.retain();
  try {
    return await operation();
  } finally {
    release();
  }
}

export function preflight(request: IncomingMessage, host: string) {
  const headers = protocol.headersOf(request);
  if (protocol.first(headers, 'host') !== host) throw 400;
  const origin = protocol.first(headers, 'origin');
  if (origin === undefined || !protocol.extensionOrigin(origin)) throw 403;
  const method = protocol.first(headers, 'access-control-request-method');
  if (method !== 'GET' && method !== 'POST') throw 405;
  const response = withOrigin(jsonResponse(204, null), origin);
  Object.assign(response.headers, {
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Content-Type, X-Metadata, X-Research-Assistant-Token, X-Research-Assistant-Instance-ID, X-Research-Assistant-Connector-API-Version',
    'x-research-assistant-application': 'research-assistant',
    'x-research-assistant-connector-api-version': API_VERSION,
    'access-control-allow-private-network': 'true',
  });
  return response;
}

export function jsonResponse(status: number, value: JsonValue, version = '0.8.0'): HttpResponse {
  return {
    status,
    body: status === 204 ? new Uint8Array() : encodeCanonicalJsonValue(value),
    headers: {
      'content-type': 'application/json',
      'x-research-assistant-application': 'research-assistant',
      'x-research-assistant-connector-api-version': API_VERSION,
      'cache-control': 'no-store',
      connection: 'close',
      'x-research-assistant-version': version,
    },
  };
}

export function error(status: number, code: string, message: string, version?: string) {
  return jsonResponse(status, {error: code, message}, version);
}

export function withOrigin(response: HttpResponse, origin: string | undefined) {
  if (origin !== undefined && protocol.extensionOrigin(origin)) {
    response.headers['access-control-allow-origin'] = origin;
    response.headers.vary = 'Origin';
  }
  return response;
}
