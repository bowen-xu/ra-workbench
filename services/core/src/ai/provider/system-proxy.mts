import { execFile } from 'node:child_process';
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher, type RequestInit as UndiciRequestInit } from 'undici';

export interface ResolvedProxyConfig {
  readonly httpProxy: string | null;
  readonly httpsProxy: string | null;
  readonly socksProxy?: string | null;
  readonly bypassRules: readonly string[];
}

const EMPTY_PROXY_CONFIG: ResolvedProxyConfig = {
  httpProxy: null,
  httpsProxy: null,
  socksProxy: null,
  bypassRules: [],
};

const SYSTEM_PROXY_CACHE_TTL_MS = 15_000;
const OS_COMMAND_TIMEOUT_MS = 1_500;

let cachedOsProxy: { readonly config: ResolvedProxyConfig; readonly expiresAtMs: number } | null = null;
let inflightOsProxy: Promise<ResolvedProxyConfig> | null = null;

function normalizeProxyUri(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    const allowedProtocol =
      parsed.protocol === 'http:'
      || parsed.protocol === 'https:'
      || parsed.protocol === 'socks5:'
      || parsed.protocol === 'socks:';
    if (!allowedProtocol || parsed.hostname === '') {
      return null;
    }
    return parsed.toString().replace(/\/$/u, '');
  } catch {
    return null;
  }
}

function formatHostPortProxy(host: string | undefined, port: string | undefined, scheme: 'http' | 'socks5' = 'http'): string | null {
  if (!host || !port) {
    return null;
  }
  const cleanHost = host.trim();
  const cleanPort = port.trim();
  if (cleanHost === '' || !/^\d+$/u.test(cleanPort)) {
    return null;
  }
  const bracketedHost = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost;
  return normalizeProxyUri(`${scheme}://${bracketedHost}:${cleanPort}`);
}

export function parseMacOsScutilProxy(output: string): ResolvedProxyConfig {
  const kv = new Map<string, string>();
  const bypassRules: string[] = [];
  let inExceptions = false;

  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === '') {
      continue;
    }
    if (!inExceptions && /^ExceptionsList\s*:\s*<array>\s*\{/u.test(line)) {
      inExceptions = true;
      continue;
    }
    if (inExceptions) {
      if (line === '}') {
        inExceptions = false;
        continue;
      }
      const itemMatch = /^\d+\s*:\s*(.+)$/u.exec(line);
      if (itemMatch?.[1]) {
        const rule = itemMatch[1].trim();
        if (rule !== '') {
          bypassRules.push(rule);
        }
      }
      continue;
    }
    const match = /^([A-Za-z0-9_]+)\s*:\s*(.+)$/u.exec(line);
    if (match?.[1] && match[2]) {
      kv.set(match[1], match[2].trim());
    }
  }

  const httpProxy = kv.get('HTTPEnable') === '1'
    ? formatHostPortProxy(kv.get('HTTPProxy'), kv.get('HTTPPort'), 'http')
    : null;
  const httpsProxy = kv.get('HTTPSEnable') === '1'
    ? formatHostPortProxy(kv.get('HTTPSProxy'), kv.get('HTTPSPort'), 'http')
    : null;
  const socksProxy = kv.get('SOCKSEnable') === '1'
    ? formatHostPortProxy(kv.get('SOCKSProxy'), kv.get('SOCKSPort'), 'socks5')
    : null;

  return {
    httpProxy,
    httpsProxy,
    socksProxy,
    bypassRules,
  };
}

export function parseWindowsRegProxy(output: string): ResolvedProxyConfig {
  let enabled = false;
  let proxyServer = '';
  let proxyOverride = '';

  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const enableMatch = /^ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/iu.exec(line);
    if (enableMatch?.[1]) {
      const n = enableMatch[1].toLowerCase().startsWith('0x')
        ? Number.parseInt(enableMatch[1], 16)
        : Number.parseInt(enableMatch[1], 10);
      enabled = n === 1;
      continue;
    }
    const serverMatch = /^ProxyServer\s+REG_SZ\s+(.+)$/iu.exec(line);
    if (serverMatch?.[1]) {
      proxyServer = serverMatch[1].trim();
      continue;
    }
    const overrideMatch = /^ProxyOverride\s+REG_SZ\s+(.+)$/iu.exec(line);
    if (overrideMatch?.[1]) {
      proxyOverride = overrideMatch[1].trim();
    }
  }

  if (!enabled || proxyServer === '') {
    return EMPTY_PROXY_CONFIG;
  }

  let httpProxy: string | null = null;
  let httpsProxy: string | null = null;
  if (proxyServer.includes('=')) {
    for (const part of proxyServer.split(';')) {
      const [schemeRaw, addrRaw] = part.split('=', 2);
      const scheme = (schemeRaw ?? '').trim().toLowerCase();
      const uri = normalizeProxyUri(addrRaw);
      if (scheme === 'http' && uri !== null) {
        httpProxy = uri;
      } else if (scheme === 'https' && uri !== null) {
        httpsProxy = uri;
      }
    }
  } else {
    const uri = normalizeProxyUri(proxyServer);
    httpProxy = uri;
    httpsProxy = uri;
  }

  const bypassRules = proxyOverride === ''
    ? []
    : proxyOverride.split(';').map(s => s.trim()).filter(Boolean);

  return {
    httpProxy,
    httpsProxy,
    bypassRules,
  };
}

export function readEnvProxy(env: NodeJS.ProcessEnv = process.env): ResolvedProxyConfig | null {
  const allProxy = normalizeProxyUri(env.ALL_PROXY ?? env.all_proxy);
  const httpProxy = normalizeProxyUri(env.HTTP_PROXY ?? env.http_proxy) ?? allProxy;
  const httpsProxy = normalizeProxyUri(env.HTTPS_PROXY ?? env.https_proxy) ?? httpProxy;
  const socksProxy = allProxy !== null && (allProxy.startsWith('socks5://') || allProxy.startsWith('socks://')) ? allProxy : null;
  if (httpProxy === null && httpsProxy === null && socksProxy === null) {
    return null;
  }
  const rawNoProxy = env.NO_PROXY ?? env.no_proxy ?? '';
  const bypassRules = rawNoProxy === ''
    ? []
    : rawNoProxy.split(',').map(item => item.trim()).filter(Boolean);
  return {
    httpProxy,
    httpsProxy,
    socksProxy,
    bypassRules,
  };
}

function execText(command: string, args: readonly string[]): Promise<string | null> {
  return new Promise(resolve => {
    execFile(command, [...args], { timeout: OS_COMMAND_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      if (err || typeof stdout !== 'string') {
        resolve(null);
        return;
      }
      resolve(stdout);
    });
  });
}

async function discoverOsSystemProxy(): Promise<ResolvedProxyConfig> {
  if (process.platform === 'darwin') {
    const out = await execText('/usr/sbin/scutil', ['--proxy']) ?? await execText('scutil', ['--proxy']);
    return out !== null ? parseMacOsScutilProxy(out) : EMPTY_PROXY_CONFIG;
  }
  if (process.platform === 'win32') {
    const out = await execText('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings']);
    return out !== null ? parseWindowsRegProxy(out) : EMPTY_PROXY_CONFIG;
  }
  return EMPTY_PROXY_CONFIG;
}

export function invalidateSystemProxyCache(): void {
  cachedOsProxy = null;
}

export async function resolveActiveProxyConfig(): Promise<ResolvedProxyConfig> {
  const envConfig = readEnvProxy();
  if (envConfig !== null) {
    return envConfig;
  }
  const now = Date.now();
  if (cachedOsProxy !== null && now < cachedOsProxy.expiresAtMs) {
    return cachedOsProxy.config;
  }
  if (inflightOsProxy !== null) {
    return inflightOsProxy;
  }
  inflightOsProxy = discoverOsSystemProxy()
    .catch(() => EMPTY_PROXY_CONFIG)
    .then(config => {
      cachedOsProxy = { config, expiresAtMs: Date.now() + SYSTEM_PROXY_CACHE_TTL_MS };
      inflightOsProxy = null;
      return config;
    });
  return inflightOsProxy;
}

export function isLoopbackOrInternalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/gu, '');
  return (
    lower === 'localhost'
    || lower === '127.0.0.1'
    || lower === '::1'
    || lower === '0.0.0.0'
    || lower.startsWith('127.')
    || lower.endsWith('.localhost')
    || lower.endsWith('.invalid')
  );
}

function matchesBypassRule(hostname: string, port: string, rawRule: string): boolean {
  const rule = rawRule.trim().toLowerCase();
  if (rule === '') {
    return false;
  }
  if (rule === '*') {
    return true;
  }
  if (rule === '<local>') {
    return !hostname.includes('.');
  }
  const hostWithPort = port !== '' ? `${hostname}:${port}` : hostname;
  if (rule.includes('*')) {
    const escaped = rule.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*');
    const regex = new RegExp(`^${escaped}$`, 'iu');
    return regex.test(hostname) || regex.test(hostWithPort);
  }
  const cleanDomain = rule.startsWith('.') ? rule.slice(1) : rule;
  if (cleanDomain.includes(':')) {
    return hostWithPort === cleanDomain;
  }
  return hostname === cleanDomain || hostname.endsWith(`.${cleanDomain}`);
}

export function shouldBypassProxy(targetUrl: URL, bypassRules: readonly string[]): boolean {
  const hostname = targetUrl.hostname.toLowerCase().replace(/^\[|\]$/gu, '');
  if (isLoopbackOrInternalHost(hostname)) {
    return true;
  }
  const port = targetUrl.port;
  return bypassRules.some(rule => matchesBypassRule(hostname, port, rule));
}

export function selectProxyUriForUrl(targetUrl: URL, config: ResolvedProxyConfig): string | null {
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return null;
  }
  if (shouldBypassProxy(targetUrl, config.bypassRules)) {
    return null;
  }
  const fallbackSocks = config.socksProxy ?? null;
  return targetUrl.protocol === 'https:'
    ? (config.httpsProxy ?? config.httpProxy ?? fallbackSocks)
    : (config.httpProxy ?? config.httpsProxy ?? fallbackSocks);
}

function extractTargetUrl(input: Request | URL | string): URL | null {
  try {
    if (input instanceof URL) {
      return input;
    }
    if (typeof input === 'string') {
      return new URL(input);
    }
    return new URL(input.url);
  } catch {
    return null;
  }
}

const errorProxyContext = new WeakMap<object, string | null>();

function sanitizeProxyHostPort(proxyUri: string | null): string | null {
  if (proxyUri === null) {
    return null;
  }
  try {
    const parsed = new URL(proxyUri);
    const scheme = parsed.protocol.replace(/:$/u, '');
    return `${scheme}://${parsed.host}`;
  } catch {
    return null;
  }
}

function sanitizeTargetHost(target: Request | URL | string): string {
  const url = extractTargetUrl(target);
  return url !== null ? url.host : '目标服务';
}

function collectCauseChain(cause: unknown): readonly Error[] {
  const chain: Error[] = [];
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current instanceof Error; depth++) {
    chain.push(current);
    current = (current as Error & { readonly cause?: unknown }).cause;
  }
  return chain;
}

function errorCodeOf(error: Error): string | null {
  const raw = (error as Error & { readonly code?: unknown }).code;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

export function isOutboundTimeoutError(cause: unknown): boolean {
  for (const err of collectCauseChain(cause)) {
    if (err.name === 'TimeoutError' || err.name === 'ConnectTimeoutError' || err.name === 'HeadersTimeoutError' || err.name === 'BodyTimeoutError') {
      return true;
    }
    const code = errorCodeOf(err);
    if (
      code === 'UND_ERR_CONNECT_TIMEOUT'
      || code === 'UND_ERR_HEADERS_TIMEOUT'
      || code === 'UND_ERR_BODY_TIMEOUT'
      || code === 'ETIMEDOUT'
    ) {
      return true;
    }
  }
  return false;
}

export function isOutboundHeaderInputError(cause: unknown): boolean {
  if (!(cause instanceof TypeError)) {
    return false;
  }
  const hasNetworkCause = (cause as Error & { readonly cause?: unknown }).cause !== undefined;
  if (hasNetworkCause) {
    return false;
  }
  return /ByteString|invalid header|Headers\./iu.test(cause.message);
}

export function isRetryableOutboundTransportError(cause: unknown, callerSignal?: AbortSignal | null): boolean {
  if (callerSignal?.aborted) {
    return false;
  }
  if (isOutboundHeaderInputError(cause)) {
    return false;
  }
  for (const err of collectCauseChain(cause)) {
    if (err.name === 'AbortError') {
      return false;
    }
  }
  return cause instanceof Error;
}

export function describeOutboundError(cause: unknown, target: Request | URL | string): string {
  const host = sanitizeTargetHost(target);
  const proxyUri = typeof cause === 'object' && cause !== null ? (errorProxyContext.get(cause) ?? null) : null;
  const safeProxy = sanitizeProxyHostPort(proxyUri);
  const route = safeProxy !== null ? `经代理 ${safeProxy}` : '直连';
  const chain = collectCauseChain(cause);

  let code: string | null = null;
  let proxyStatus: string | null = null;
  for (let i = chain.length - 1; i >= 0; i--) {
    const err = chain[i]!;
    const foundCode = errorCodeOf(err);
    if (foundCode !== null && code === null) {
      code = foundCode;
    }
    const proxyMatch = /Proxy response \((\d{3})\)/u.exec(err.message);
    if (proxyMatch?.[1] && proxyStatus === null) {
      proxyStatus = `代理返回 HTTP ${proxyMatch[1]}`;
    }
  }

  if (proxyStatus !== null) {
    return `${route}访问 ${host} 失败：${proxyStatus}`;
  }
  if (isOutboundTimeoutError(cause)) {
    return `${route}连接 ${host} 超时${code !== null ? `（${code}）` : ''}`;
  }
  if (code !== null) {
    return `${route}访问 ${host} 失败（${code}）`;
  }
  const leafName = chain[chain.length - 1]?.name;
  return `${route}访问 ${host} 失败${leafName ? `（${leafName}）` : ''}`;
}

async function normalizeUndiciFetchArgs(
  input: Request | URL | string,
  init: RequestInit | undefined,
  dispatcher: Dispatcher,
): Promise<readonly [string | URL, UndiciRequestInit]> {
  if (typeof input === 'string' || input instanceof URL) {
    return [input, { ...(init as UndiciRequestInit | undefined), dispatcher }];
  }
  const mergedHeaders: [string, string][] = [...input.headers.entries()];
  const finalHeaders = init?.headers !== undefined ? init.headers : mergedHeaders;
  const signal = init?.signal !== undefined ? init.signal : input.signal;
  let body: BodyInit | null | undefined = init?.body;
  let needsDuplex = false;
  if (body === undefined && input.body !== null) {
    // Materialize global Request body into a known-length Uint8Array so undici sends
    // Content-Length (preserving original Web Request semantics instead of chunked TE).
    body = new Uint8Array(await input.arrayBuffer());
  } else if (body instanceof ReadableStream) {
    needsDuplex = true;
  }
  const normalized: Record<string, unknown> = {
    method: init?.method ?? input.method,
    headers: finalHeaders,
    redirect: init?.redirect ?? input.redirect,
    ...(body !== null && body !== undefined ? { body, ...(needsDuplex ? { duplex: 'half' } : {}) } : {}),
    ...(signal !== null && signal !== undefined ? { signal } : {}),
    dispatcher,
  };
  return [input.url, normalized as UndiciRequestInit];
}

export class OutboundHttpClient implements AsyncDisposable {
  private readonly connectTimeoutMs: number;
  private readonly directAgent: Agent;
  private readonly proxyAgents = new Map<string, ProxyAgent>();
  private closed = false;

  constructor(options?: { readonly connectTimeoutMs?: number }) {
    this.connectTimeoutMs = options?.connectTimeoutMs ?? 15_000;
    this.directAgent = new Agent({ connect: { timeout: this.connectTimeoutMs } });
  }

  async resolveDispatcher(targetUrl: URL | null): Promise<{ readonly dispatcher: Dispatcher; readonly proxyUri: string | null }> {
    if (this.closed || targetUrl === null || isLoopbackOrInternalHost(targetUrl.hostname)) {
      return { dispatcher: this.directAgent, proxyUri: null };
    }
    const config = await resolveActiveProxyConfig();
    const proxyUri = selectProxyUriForUrl(targetUrl, config);
    if (proxyUri === null) {
      return { dispatcher: this.directAgent, proxyUri: null };
    }
    let agent = this.proxyAgents.get(proxyUri);
    if (agent === undefined) {
      agent = new ProxyAgent({
        uri: proxyUri,
        connect: { timeout: this.connectTimeoutMs },
        proxyTls: { timeout: this.connectTimeoutMs },
        requestTls: { timeout: this.connectTimeoutMs },
      });
      this.proxyAgents.set(proxyUri, agent);
    }
    return { dispatcher: agent, proxyUri };
  }

  async dispatcherFor(targetUrl: URL | null): Promise<Dispatcher> {
    return (await this.resolveDispatcher(targetUrl)).dispatcher;
  }

  private evictProxyAgent(proxyUri: string): void {
    const stale = this.proxyAgents.get(proxyUri);
    if (stale !== undefined) {
      this.proxyAgents.delete(proxyUri);
      void stale.close().catch(() => undefined);
    }
  }

  async fetch(input: Request | URL | string, init?: RequestInit): Promise<Response> {
    const targetUrl = extractTargetUrl(input);
    const { dispatcher, proxyUri } = await this.resolveDispatcher(targetUrl);
    const [fetchUrl, fetchInit] = await normalizeUndiciFetchArgs(input, init, dispatcher);
    try {
      const response = await undiciFetch(fetchUrl, fetchInit);
      return response as unknown as Response;
    } catch (cause) {
      if (typeof cause === 'object' && cause !== null) {
        errorProxyContext.set(cause, proxyUri);
      }
      const callerSignal = init?.signal ?? (typeof input !== 'string' && !(input instanceof URL) ? input.signal : undefined);
      if (isRetryableOutboundTransportError(cause, callerSignal)) {
        invalidateSystemProxyCache();
        if (proxyUri !== null) {
          this.evictProxyAgent(proxyUri);
        }
      }
      throw cause;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const closers: Promise<void>[] = [this.directAgent.close().catch(() => undefined)];
    for (const agent of this.proxyAgents.values()) {
      closers.push(agent.close().catch(() => undefined));
    }
    this.proxyAgents.clear();
    await Promise.all(closers);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}

let sharedClient: OutboundHttpClient | null = null;

function getSharedOutboundClient(): OutboundHttpClient {
  if (sharedClient === null) {
    sharedClient = new OutboundHttpClient({ connectTimeoutMs: 15_000 });
  }
  return sharedClient;
}

export async function outboundFetch(input: Request | URL | string, init?: RequestInit): Promise<Response> {
  return getSharedOutboundClient().fetch(input, init);
}
