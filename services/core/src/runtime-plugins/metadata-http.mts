// Bounded HTTP client for remote metadata and content-object fetches using an environment-proxy dispatcher.
import {isIP} from 'node:net';
import {EnvHttpProxyAgent, fetch} from 'undici';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';

const DEFAULT_USER_AGENT = 'ResearchAssistant/0.8 (local desktop research tool)';
const DEFAULT_TEXT_TIMEOUT_MS = 20_000;
const DEFAULT_BINARY_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 8;
const MAX_TRANSIENT_RETRIES = 1;
const DEFAULT_RETRY_DELAY_MS = 400;
const MAX_RETRY_DELAY_MS = 3_000;
const MAX_SESSION_COOKIES = 64;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TRANSIENT_RETRY_STATUSES = new Set([429, 502, 503, 504]);

export interface MetadataHttpBody {
  readonly contentType: string;
  readonly body: string;
  readonly finalHttps: boolean;
}

export interface MetadataHttpBinary {
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly finalUrl: string;
  readonly finalHttps: boolean;
}

export interface MetadataHttpRequestOptions {
  readonly lenientEncoding?: boolean;
  readonly userAgentSuffix?: string;
  readonly timeoutMs?: number;
}

export type MetadataHttpError =
  | {readonly kind: 'invalidResolver'; readonly cause: string}
  | {readonly kind: 'client'; readonly cause: string}
  | {readonly kind: 'send'; readonly cause: string}
  | {readonly kind: 'notFound'}
  | {readonly kind: 'status'; readonly status: number; readonly cause: string}
  | {readonly kind: 'tooLarge'; readonly status: number}
  | {readonly kind: 'read'; readonly status: number; readonly cause: string}
  | {readonly kind: 'utf8'; readonly status: number; readonly cause: string};

/** Validates that a URL is either HTTPS or credential-free loopback HTTP. Returns null when allowed. */
export function checkSafeHttpUrl(url: URL): string | null {
  if (url.username !== '' || url.password !== '') {
    return 'URL must not contain credentials';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:') {
    const host = url.hostname.replace(/^\[|\]$/gu, '');
    const family = isIP(host);
    const loopback = family === 4 ? host.split('.')[0] === '127' : family === 6 && host === '::1';
    if (loopback) return null;
  }
  return 'URL must use HTTPS or a credential-free loopback HTTP address';
}

interface StoredCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly hostOnly: boolean;
  readonly path: string;
  readonly secure: boolean;
}

function defaultCookiePath(pathname: string): string {
  if (!pathname.startsWith('/') || pathname === '/') return '/';
  const lastSlash = pathname.lastIndexOf('/');
  return lastSlash <= 0 ? '/' : pathname.slice(0, lastSlash);
}

/** Per-request in-memory cookie jar scoped to redirect chains so remote portals do not loop. */
class SessionCookieJar {
  private readonly cookies = new Map<string, StoredCookie>();

  storeFromResponse(url: URL, headers: {getSetCookie?: () => string[]}): void {
    const rawList = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    const host = url.hostname.toLowerCase();
    for (const raw of rawList) {
      const segments = raw.split(';');
      const pair = segments[0] ?? '';
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (name.length === 0) continue;

      let domain = host;
      let hostOnly = true;
      let cookiePath = defaultCookiePath(url.pathname);
      let secure = false;
      let expired = false;
      let rejected = false;

      for (let i = 1; i < segments.length; i += 1) {
        const segment = segments[i]!.trim();
        if (segment.length === 0) continue;
        const idx = segment.indexOf('=');
        const attrName = (idx >= 0 ? segment.slice(0, idx) : segment).trim().toLowerCase();
        const attrVal = idx >= 0 ? segment.slice(idx + 1).trim() : '';
        if (attrName === 'domain') {
          const normalized = attrVal.replace(/^\.+/u, '').toLowerCase();
          if (normalized.length === 0 || isIP(normalized) !== 0 || (host !== normalized && !host.endsWith(`.${normalized}`))) {
            rejected = true;
            break;
          }
          domain = normalized;
          hostOnly = false;
        } else if (attrName === 'path') {
          if (attrVal.startsWith('/')) cookiePath = attrVal;
        } else if (attrName === 'secure') {
          secure = true;
        } else if (attrName === 'max-age') {
          if (/^-?[0-9]+$/u.test(attrVal) && Number(attrVal) <= 0) expired = true;
        } else if (attrName === 'expires') {
          const timestamp = Date.parse(attrVal);
          if (!Number.isNaN(timestamp) && timestamp <= Date.now()) expired = true;
        }
      }
      if (rejected) continue;
      const key = `${domain}\0${hostOnly ? '1' : '0'}\0${cookiePath}\0${name}`;
      if (expired) {
        this.cookies.delete(key);
      } else if (this.cookies.has(key) || this.cookies.size < MAX_SESSION_COOKIES) {
        this.cookies.set(key, {name, value, domain, hostOnly, path: cookiePath, secure});
      }
    }
  }

  headerFor(url: URL): string | undefined {
    if (this.cookies.size === 0) return undefined;
    const host = url.hostname.toLowerCase();
    const isHttps = url.protocol === 'https:';
    const pathname = url.pathname || '/';
    const matched: string[] = [];
    for (const cookie of this.cookies.values()) {
      if (cookie.secure && !isHttps) continue;
      const domainMatch = cookie.hostOnly
        ? host === cookie.domain
        : host === cookie.domain || host.endsWith(`.${cookie.domain}`);
      if (!domainMatch) continue;
      const pathMatch = pathname === cookie.path
        || (cookie.path.endsWith('/') ? pathname.startsWith(cookie.path) : pathname.startsWith(`${cookie.path}/`));
      if (!pathMatch) continue;
      matched.push(`${cookie.name}=${cookie.value}`);
    }
    return matched.length > 0 ? matched.join('; ') : undefined;
  }
}

function buildUserAgent(suffix?: string): string {
  if (suffix === undefined) return DEFAULT_USER_AGENT;
  const trimmed = suffix.trim();
  if (trimmed.length === 0 || trimmed.length > 128 || !/^[\x20-\x7e]+$/u.test(trimmed)) {
    return DEFAULT_USER_AGENT;
  }
  return `${DEFAULT_USER_AGENT} ${trimmed}`;
}

function parseRetryAfterMs(header: string | null): number {
  if (header === null) return DEFAULT_RETRY_DELAY_MS;
  const trimmed = header.trim();
  if (/^[0-9]+$/u.test(trimmed)) {
    return Math.min(Math.max(0, Number(trimmed) * 1000), MAX_RETRY_DELAY_MS);
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isNaN(timestamp)) {
    return Math.min(Math.max(0, timestamp - Date.now()), MAX_RETRY_DELAY_MS);
  }
  return DEFAULT_RETRY_DELAY_MS;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('request aborted'));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('request aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, {once: true});
  });
}

function extractCharset(contentType: string): string | null {
  const match = /;\s*charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/iu.exec(contentType);
  const raw = (match?.[1] ?? match?.[2] ?? '').trim();
  return raw.length > 0 ? raw : null;
}

function decodeTextBody(
  bytes: Uint8Array,
  contentType: string,
  lenientEncoding: boolean,
  status: number,
): SerdeResult<string, MetadataHttpError> {
  if (!lenientEncoding) {
    try {
      return {Ok: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes)};
    } catch (cause) {
      return {Err: {kind: 'utf8', status, cause: `invalid utf-8: ${String(cause)}`}};
    }
  }
  const charset = extractCharset(contentType);
  if (charset !== null) {
    try {
      return {Ok: new TextDecoder(charset, {fatal: true, ignoreBOM: true}).decode(bytes)};
    } catch (cause) {
      if (!(cause instanceof RangeError) && !/^utf-?8$/iu.test(charset)) {
        try {
          return {Ok: new TextDecoder(charset, {fatal: false, ignoreBOM: true}).decode(bytes)};
        } catch {
          // Fall through to UTF-8 / windows-1252 decoding below.
        }
      }
    }
  }
  try {
    return {Ok: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes)};
  } catch {
    return {Ok: new TextDecoder('windows-1252', {fatal: false, ignoreBOM: true}).decode(bytes)};
  }
}

async function readBoundedResponseBytes(
  response: Awaited<ReturnType<typeof fetch>>,
  limit: number,
  status: number,
): Promise<SerdeResult<Uint8Array, MetadataHttpError>> {
  const stream = response.body;
  if (stream === null) return {Ok: new Uint8Array(0)};
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return {Err: {kind: 'tooLarge', status}};
      }
      chunks.push(chunk);
    }
  } catch (cause) {
    await reader.cancel().catch(() => {});
    return {Err: {kind: 'read', status, cause: String(cause)}};
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 0) return {Ok: new Uint8Array(0)};
  if (chunks.length === 1) return {Ok: chunks[0]!};
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {Ok: merged};
}

export class MetadataHttp implements AsyncDisposable {
  private readonly client = new EnvHttpProxyAgent({proxyTunnel: false});
  static new(): MetadataHttp {return new MetadataHttp();}

  private async fetchBytes(
    resolver: URL,
    accept: string,
    limit: number,
    defaultTimeoutMs: number,
    signal?: AbortSignal,
    options?: MetadataHttpRequestOptions,
  ): Promise<SerdeResult<MetadataHttpBinary & {readonly status: number}, MetadataHttpError>> {
    const initialUnsafe = checkSafeHttpUrl(resolver);
    if (initialUnsafe !== null) {
      return {Err: {kind: 'invalidResolver', cause: initialUnsafe}};
    }
    const timeoutMs = options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs : defaultTimeoutMs;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error('request timed out')), timeoutMs);
    const cancel = () => abort.abort(signal?.reason);
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
    const userAgent = buildUserAgent(options?.userAgentSuffix);
    const cookies = new SessionCookieJar();
    let response: Awaited<ReturnType<typeof fetch>> | undefined;
    try {
      let url = resolver;
      let redirects = 0;
      let retries = 0;
      for (;;) {
        try {
          const cookieHeader = cookies.headerFor(url);
          const headers: Record<string, string> = {
            Accept: accept,
            'User-Agent': userAgent,
            ...(cookieHeader === undefined ? {} : {Cookie: cookieHeader}),
          };
          response = await fetch(url, {dispatcher: this.client, redirect: 'manual', signal: abort.signal, headers});
          cookies.storeFromResponse(url, response.headers);
        } catch (cause) {
          return {Err: {kind: 'send', cause: String(cause)}};
        }

        const location = response.headers.get('location');
        if (REDIRECT_STATUSES.has(response.status) && location !== null) {
          await response.body?.cancel().catch(() => {});
          response = undefined;
          if (redirects >= MAX_REDIRECTS) {
            return {Err: {kind: 'send', cause: 'Error: too many redirects'}};
          }
          let nextUrl: URL;
          try {
            nextUrl = new URL(location, url);
          } catch (cause) {
            return {Err: {kind: 'invalidResolver', cause: `invalid redirect url: ${String(cause)}`}};
          }
          const unsafeRedirect = checkSafeHttpUrl(nextUrl);
          if (unsafeRedirect !== null) {
            return {Err: {kind: 'invalidResolver', cause: `unsafe redirect target: ${unsafeRedirect}`}};
          }
          url = nextUrl;
          redirects += 1;
          continue;
        }

        if (TRANSIENT_RETRY_STATUSES.has(response.status) && retries < MAX_TRANSIENT_RETRIES) {
          const delayMs = parseRetryAfterMs(response.headers.get('retry-after'));
          await response.body?.cancel().catch(() => {});
          response = undefined;
          retries += 1;
          try {
            await sleepAbortable(delayMs, abort.signal);
          } catch (cause) {
            return {Err: {kind: 'send', cause: String(cause)}};
          }
          continue;
        }

        break;
      }

      const header = response.headers.get('content-type') ?? '';
      const status = response.status;
      // Preserve ASCII-only header filtering while permitting HTAB.
      const contentType = /^[\t\x20-\x7e]*$/u.test(header) ? header : '';
      if (status === 404) return {Err: {kind: 'notFound'}};
      if (status >= 400 && status <= 599) return {Err: {kind: 'status', status, cause: `HTTP status ${status} for url (${url.href})`}};
      const rawLength = response.headers.get('content-length');
      if (rawLength !== null && /^[0-9]+$/u.test(rawLength) && BigInt(rawLength) > BigInt(limit)) {
        await response.body?.cancel().catch(() => {});
        return {Err: {kind: 'tooLarge', status}};
      }
      const bodyResult = await readBoundedResponseBytes(response, limit, status);
      if ('Err' in bodyResult) return bodyResult;
      return {Ok: {status, contentType, bytes: bodyResult.Ok, finalUrl: url.href, finalHttps: url.protocol === 'https:'}};
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (response?.body !== null && response?.body !== undefined && !response.bodyUsed) {
        await response.body.cancel().catch(() => {});
      }
    }
  }

  async get(
    resolver: URL,
    accept: string,
    limit: number,
    signal?: AbortSignal,
    options?: MetadataHttpRequestOptions,
  ): Promise<SerdeResult<MetadataHttpBody, MetadataHttpError>> {
    const res = await this.fetchBytes(resolver, accept, limit, DEFAULT_TEXT_TIMEOUT_MS, signal, options);
    if ('Err' in res) return res;
    const decoded = decodeTextBody(res.Ok.bytes, res.Ok.contentType, options?.lenientEncoding === true, res.Ok.status);
    if ('Err' in decoded) return decoded;
    return {Ok: {contentType: res.Ok.contentType, body: decoded.Ok, finalHttps: res.Ok.finalHttps}};
  }

  async getBinary(
    resolver: URL,
    accept: string,
    limit: number,
    signal?: AbortSignal,
    options?: MetadataHttpRequestOptions,
  ): Promise<SerdeResult<MetadataHttpBinary, MetadataHttpError>> {
    const res = await this.fetchBytes(resolver, accept, limit, DEFAULT_BINARY_TIMEOUT_MS, signal, options);
    if ('Err' in res) return res;
    return {Ok: {contentType: res.Ok.contentType, bytes: res.Ok.bytes, finalUrl: res.Ok.finalUrl, finalHttps: res.Ok.finalHttps}};
  }

  [Symbol.asyncDispose](): Promise<void> {return this.client.close();}
}
