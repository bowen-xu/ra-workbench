import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatGptAccountStatus, ChatGptLoginStart } from './model.mts';
import { AiError } from './error.mts';

export const CHATGPT_OAUTH_ISSUER = 'https://auth.openai.com';
export const CHATGPT_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CHATGPT_OAUTH_SCOPE = 'openid profile email offline_access';
export const CHATGPT_OAUTH_ORIGINATOR = 'codex_cli_rs';
export const CHATGPT_OAUTH_CALLBACK_PORT = 1455;
export const CHATGPT_OAUTH_CALLBACK_PATH = '/auth/callback';

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const HTTP_TIMEOUT_MS = 30_000;
const MAX_AUTH_FILE_BYTES = 256 * 1024;
const MAX_TOKEN_RESPONSE_BYTES = 256 * 1024;
const ACCESS_TOKEN_REFRESH_MARGIN_SECONDS = 300n;
const ACCESS_TOKEN_MIN_USABLE_SECONDS = 35n;
const MAX_TOKEN_REFRESH_AGE_MS = 8 * 24 * 60 * 60 * 1000;

const PERMANENT_REFRESH_ERRORS = new Set([
  'invalid_grant',
  'refresh_token_expired',
  'refresh_token_reused',
  'refresh_token_invalidated',
  'unauthorized_client',
]);

export interface StoredChatGptTokens {
  readonly id_token: string | null;
  readonly access_token: string;
  readonly refresh_token: string | null;
  readonly account_id: string | null;
}

export interface StoredChatGptAuth {
  readonly auth_mode: 'chatgpt';
  readonly OPENAI_API_KEY: null;
  readonly tokens: StoredChatGptTokens;
  readonly last_refresh: string | null;
}

export interface ManagedAuthStatusPayload {
  readonly authMethod: 'chatgpt' | null;
  readonly requiresOpenaiAuth: true;
  readonly authToken: string | null;
}

export interface ChatGptOAuthOptions {
  readonly codexHome: string;
  readonly issuer?: string;
  readonly clientId?: string;
  readonly callbackPort?: number;
  readonly loginTimeoutMs?: number;
  readonly httpTimeoutMs?: number;
  readonly allowInsecureIssuerForTest?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly onAuthChanged?: () => void;
}

interface PendingLoginSession {
  readonly loginId: string;
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly server: Server;
  readonly timer: ReturnType<typeof setTimeout>;
  closed: boolean;
}

interface ParsedJwtClaims {
  readonly exp: bigint | null;
  readonly email: string | null;
  readonly planType: string | null;
  readonly accountId: string | null;
}

interface TokenExchangePayload {
  readonly access_token: string;
  readonly refresh_token: string | null;
  readonly id_token: string | null;
}

const SUCCESS_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Research Assistant · ChatGPT 登录成功</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8f8f5; color: #1f2922; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  main { background: #fff; border: 1px solid #dfe5df; border-radius: 12px; padding: 28px 32px; max-width: 420px; text-align: center; box-shadow: 0 6px 24px rgba(20, 40, 28, 0.06); }
  h1 { font-size: 18px; margin: 0 0 10px; color: #1f5135; }
  p { font-size: 14px; line-height: 1.6; margin: 0; color: #4b5a50; }
</style>
</head>
<body>
<main>
  <h1>ChatGPT 登录成功</h1>
  <p>登录状态已安全保存在 Research Assistant 中，现在可以关闭此标签页并返回应用。</p>
</main>
</body>
</html>`;

const FAILURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Research Assistant · ChatGPT 登录未完成</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8f8f5; color: #1f2922; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  main { background: #fff; border: 1px solid #ead8d5; border-radius: 12px; padding: 28px 32px; max-width: 420px; text-align: center; box-shadow: 0 6px 24px rgba(40, 20, 20, 0.06); }
  h1 { font-size: 18px; margin: 0 0 10px; color: #8c2d23; }
  p { font-size: 14px; line-height: 1.6; margin: 0; color: #5b4d4a; }
</style>
</head>
<body>
<main>
  <h1>ChatGPT 登录未完成</h1>
  <p>授权回调无效、已取消或交换凭据失败。请关闭此标签页，返回 Research Assistant 重试。</p>
</main>
</body>
</html>`;

export function generatePkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = randomBytes(64).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

export function decodeJwtClaims(token: string | null | undefined): ParsedJwtClaims {
  if (typeof token !== 'string' || token === '') {
    return { exp: null, email: null, planType: null, accountId: null };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(part => part === '')) {
    return { exp: null, email: null, planType: null, accountId: null };
  }
  const payloadSegment = parts[1]!;
  if (!/^[A-Za-z0-9_-]+$/u.test(payloadSegment) || payloadSegment.length % 4 === 1) {
    return { exp: null, email: null, planType: null, accountId: null };
  }
  let raw: unknown;
  try {
    const decoded = Buffer.from(payloadSegment, 'base64url');
    if (decoded.toString('base64url') !== payloadSegment) {
      return { exp: null, email: null, planType: null, accountId: null };
    }
    raw = JSON.parse(decoded.toString('utf8'));
  } catch {
    return { exp: null, email: null, planType: null, accountId: null };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { exp: null, email: null, planType: null, accountId: null };
  }
  const record = raw as Record<string, unknown>;
  const authClaim =
    record['https://api.openai.com/auth'] !== null &&
    typeof record['https://api.openai.com/auth'] === 'object' &&
    !Array.isArray(record['https://api.openai.com/auth'])
      ? (record['https://api.openai.com/auth'] as Record<string, unknown>)
      : null;
  const profileClaim =
    record['https://api.openai.com/profile'] !== null &&
    typeof record['https://api.openai.com/profile'] === 'object' &&
    !Array.isArray(record['https://api.openai.com/profile'])
      ? (record['https://api.openai.com/profile'] as Record<string, unknown>)
      : null;

  let exp: bigint | null = null;
  if (typeof record.exp === 'number' && Number.isSafeInteger(record.exp) && record.exp >= 0) {
    exp = BigInt(record.exp);
  }

  const emailCandidate =
    typeof record.email === 'string' && record.email.trim() !== ''
      ? record.email.trim()
      : typeof profileClaim?.email === 'string' && profileClaim.email.trim() !== ''
        ? profileClaim.email.trim()
        : null;

  const planType =
    typeof authClaim?.chatgpt_plan_type === 'string' && authClaim.chatgpt_plan_type.trim() !== ''
      ? authClaim.chatgpt_plan_type.trim()
      : null;

  const accountId =
    typeof authClaim?.chatgpt_account_id === 'string' && authClaim.chatgpt_account_id.trim() !== ''
      ? authClaim.chatgpt_account_id.trim()
      : null;

  return { exp, email: emailCandidate, planType, accountId };
}

function constantTimeStringEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      await chmod(directory, 0o700);
    }
  } catch (cause) {
    if (cause instanceof Error) {
      throw new AiError('CredentialIo', cause);
    }
    throw new AiError('CredentialIo');
  }
}

export async function readStoredChatGptAuth(codexHome: string): Promise<StoredChatGptAuth | null> {
  if (codexHome.trim() === '') {
    return null;
  }
  const filePath = join(codexHome, 'auth.json');
  let rawBytes: Buffer;
  try {
    rawBytes = await readFile(filePath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw new AiError('CredentialIo', cause instanceof Error ? cause : undefined);
  }
  if (rawBytes.length === 0 || rawBytes.length > MAX_AUTH_FILE_BYTES) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBytes.toString('utf8'));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const rawTokens = record.tokens;
  if (rawTokens === null || typeof rawTokens !== 'object' || Array.isArray(rawTokens)) {
    return null;
  }
  const tokens = rawTokens as Record<string, unknown>;
  if (typeof tokens.access_token !== 'string' || tokens.access_token.trim() === '') {
    return null;
  }
  const authMode = record.auth_mode;
  if (authMode !== undefined && authMode !== null && authMode !== 'chatgpt') {
    return null;
  }

  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: typeof tokens.id_token === 'string' && tokens.id_token !== '' ? tokens.id_token : null,
      access_token: tokens.access_token,
      refresh_token:
        typeof tokens.refresh_token === 'string' && tokens.refresh_token !== '' ? tokens.refresh_token : null,
      account_id: typeof tokens.account_id === 'string' && tokens.account_id !== '' ? tokens.account_id : null,
    },
    last_refresh: typeof record.last_refresh === 'string' && record.last_refresh !== '' ? record.last_refresh : null,
  };
}

export async function writeStoredChatGptAuth(codexHome: string, auth: StoredChatGptAuth): Promise<void> {
  await ensurePrivateDirectory(codexHome);
  const filePath = join(codexHome, 'auth.json');
  const tempPath = join(codexHome, `auth.json.${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(auth, null, 2)}\n`;
  try {
    await writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      await chmod(tempPath, 0o600);
    }
    await rename(tempPath, filePath);
  } catch (cause) {
    try {
      await unlink(tempPath);
    } catch {
      // Best-effort cleanup of staging file.
    }
    throw new AiError('CredentialIo', cause instanceof Error ? cause : undefined);
  }
}

export async function clearStoredChatGptAuth(codexHome: string): Promise<void> {
  if (codexHome.trim() === '') {
    return;
  }
  const filePath = join(codexHome, 'auth.json');
  try {
    await unlink(filePath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw new AiError('CredentialIo', cause instanceof Error ? cause : undefined);
    }
  }
}

function sendHtml(response: ServerResponse, statusCode: number, body: string): void {
  response.writeHead(statusCode, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

function parseTokenPayload(raw: unknown): TokenExchangePayload | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.access_token !== 'string' || record.access_token.trim() === '') {
    return null;
  }
  return {
    access_token: record.access_token,
    refresh_token:
      typeof record.refresh_token === 'string' && record.refresh_token.trim() !== ''
        ? record.refresh_token
        : null,
    id_token: typeof record.id_token === 'string' && record.id_token.trim() !== '' ? record.id_token : null,
  };
}

function extractOAuthErrorCode(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.error === 'string') {
    return record.error;
  }
  if (record.error !== null && typeof record.error === 'object' && !Array.isArray(record.error)) {
    const nested = record.error as Record<string, unknown>;
    if (typeof nested.code === 'string') {
      return nested.code;
    }
    if (typeof nested.error === 'string') {
      return nested.error;
    }
  }
  if (typeof record.code === 'string') {
    return record.code;
  }
  return null;
}

export class ChatGptOAuthClient {
  private readonly codexHome: string;
  private readonly issuer: string;
  private readonly clientId: string;
  private readonly callbackPort: number;
  private readonly loginTimeoutMs: number;
  private readonly httpTimeoutMs: number;
  private readonly allowInsecureIssuerForTest: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly onAuthChanged: (() => void) | undefined;

  private activeLogin: PendingLoginSession | null = null;
  private inFlightRefresh: Promise<StoredChatGptAuth | null> | null = null;
  private authGeneration = 0;

  constructor(options: ChatGptOAuthOptions) {
    this.codexHome = options.codexHome;
    this.issuer = (options.issuer ?? CHATGPT_OAUTH_ISSUER).replace(/\/+$/u, '');
    this.clientId = options.clientId ?? CHATGPT_OAUTH_CLIENT_ID;
    this.callbackPort = options.callbackPort ?? CHATGPT_OAUTH_CALLBACK_PORT;
    this.loginTimeoutMs = options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
    this.httpTimeoutMs = options.httpTimeoutMs ?? HTTP_TIMEOUT_MS;
    this.allowInsecureIssuerForTest = options.allowInsecureIssuerForTest ?? false;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.onAuthChanged = options.onAuthChanged;
  }

  private isAccessTokenUsable(auth: StoredChatGptAuth, minMarginSeconds: bigint): boolean {
    const claims = decodeJwtClaims(auth.tokens.access_token);
    if (claims.exp === null || claims.accountId === null) {
      return false;
    }
    const nowSeconds = BigInt(Math.floor(this.now() / 1000));
    return claims.exp > nowSeconds + minMarginSeconds;
  }

  private needsRefresh(auth: StoredChatGptAuth): boolean {
    if (!this.isAccessTokenUsable(auth, ACCESS_TOKEN_REFRESH_MARGIN_SECONDS)) {
      return true;
    }
    if (auth.last_refresh !== null) {
      const parsed = Date.parse(auth.last_refresh);
      if (Number.isFinite(parsed) && this.now() - parsed >= MAX_TOKEN_REFRESH_AGE_MS) {
        return true;
      }
    }
    return false;
  }

  private async resolveFreshAuth(allowRefresh: boolean): Promise<StoredChatGptAuth | null> {
    const stored = await readStoredChatGptAuth(this.codexHome);
    if (stored === null) {
      return null;
    }
    if (!allowRefresh || !this.needsRefresh(stored)) {
      return stored;
    }
    if (stored.tokens.refresh_token === null) {
      return this.isAccessTokenUsable(stored, ACCESS_TOKEN_MIN_USABLE_SECONDS) ? stored : null;
    }
    return this.refreshSingleFlight(stored);
  }

  private async refreshSingleFlight(initial: StoredChatGptAuth): Promise<StoredChatGptAuth | null> {
    if (this.inFlightRefresh !== null) {
      return this.inFlightRefresh;
    }
    const task = this.performRefresh(initial).finally(() => {
      if (this.inFlightRefresh === task) {
        this.inFlightRefresh = null;
      }
    });
    this.inFlightRefresh = task;
    return task;
  }

  private async performRefresh(initial: StoredChatGptAuth): Promise<StoredChatGptAuth | null> {
    const generation = this.authGeneration;
    // Re-read inside single-flight owner in case another update already rotated auth.json.
    const latest = (await readStoredChatGptAuth(this.codexHome)) ?? initial;
    if (!this.needsRefresh(latest)) {
      return latest;
    }
    const refreshToken = latest.tokens.refresh_token;
    if (refreshToken === null) {
      return this.isAccessTokenUsable(latest, ACCESS_TOKEN_MIN_USABLE_SECONDS) ? latest : null;
    }

    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.clientId,
    });
    const response = await this.postTokenForm(params);
    if (generation !== this.authGeneration) {
      // Logout or a fresh login completed while refresh was in flight; never clobber newer state.
      return null;
    }

    if (response.kind === 'network_error') {
      if (this.isAccessTokenUsable(latest, ACCESS_TOKEN_MIN_USABLE_SECONDS)) {
        return latest;
      }
      throw new AiError('TemporaryUnavailable');
    }

    if (response.kind === 'http_error') {
      if (
        (response.status === 400 || response.status === 401) &&
        response.errorCode !== null &&
        PERMANENT_REFRESH_ERRORS.has(response.errorCode)
      ) {
        await clearStoredChatGptAuth(this.codexHome);
        this.onAuthChanged?.();
        return null;
      }
      if (this.isAccessTokenUsable(latest, ACCESS_TOKEN_MIN_USABLE_SECONDS)) {
        return latest;
      }
      throw new AiError('TemporaryUnavailable');
    }

    const refreshedAccessClaims = decodeJwtClaims(response.payload.access_token);
    const refreshedIdClaims = decodeJwtClaims(response.payload.id_token ?? latest.tokens.id_token);
    const accountId =
      refreshedAccessClaims.accountId ?? refreshedIdClaims.accountId ?? latest.tokens.account_id;

    const updated: StoredChatGptAuth = {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        id_token: response.payload.id_token ?? latest.tokens.id_token,
        access_token: response.payload.access_token,
        refresh_token: response.payload.refresh_token ?? refreshToken,
        account_id: accountId,
      },
      last_refresh: new Date(this.now()).toISOString(),
    };
    if (generation !== this.authGeneration) {
      return null;
    }
    await writeStoredChatGptAuth(this.codexHome, updated);
    return updated;
  }

  private async postTokenForm(
    params: URLSearchParams,
  ): Promise<
    | { readonly kind: 'ok'; readonly payload: TokenExchangePayload }
    | { readonly kind: 'http_error'; readonly status: number; readonly errorCode: string | null }
    | { readonly kind: 'network_error' }
  > {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.httpTimeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.issuer}/oauth/token`, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            accept: 'application/json',
          },
          body: params.toString(),
          signal: controller.signal,
        });
      } catch {
        return { kind: 'network_error' };
      }

      const rawText = await readBoundedText(response, MAX_TOKEN_RESPONSE_BYTES);
      let parsed: unknown = null;
      if (rawText !== null) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = null;
        }
      }

      if (!response.ok) {
        return { kind: 'http_error', status: response.status, errorCode: extractOAuthErrorCode(parsed) };
      }
      const payload = parseTokenPayload(parsed);
      if (payload === null) {
        return { kind: 'http_error', status: response.status, errorCode: 'invalid_response' };
      }
      return { kind: 'ok', payload };
    } finally {
      clearTimeout(timer);
    }
  }

  async authStatus(): Promise<ManagedAuthStatusPayload> {
    const fresh = await this.resolveFreshAuth(true);
    if (fresh === null || !this.isAccessTokenUsable(fresh, ACCESS_TOKEN_MIN_USABLE_SECONDS)) {
      return {
        authMethod: null,
        requiresOpenaiAuth: true,
        authToken: null,
      };
    }
    return {
      authMethod: 'chatgpt',
      requiresOpenaiAuth: true,
      authToken: fresh.tokens.access_token,
    };
  }

  async accountStatus(): Promise<ChatGptAccountStatus> {
    let auth: StoredChatGptAuth | null = null;
    try {
      auth = await this.resolveFreshAuth(true);
    } catch {
      auth = await readStoredChatGptAuth(this.codexHome);
    }
    if (auth === null) {
      return {
        runtimeAvailable: true,
        configured: false,
        authType: '',
        email: null,
        planType: null,
      };
    }

    const idClaims = decodeJwtClaims(auth.tokens.id_token);
    const accessClaims = decodeJwtClaims(auth.tokens.access_token);
    const email = idClaims.email ?? accessClaims.email;
    const planType = idClaims.planType ?? accessClaims.planType;
    const usable = this.isAccessTokenUsable(auth, ACCESS_TOKEN_MIN_USABLE_SECONDS);

    return {
      runtimeAvailable: true,
      configured: usable,
      authType: 'chatgpt',
      email,
      planType,
    };
  }

  async startLogin(): Promise<ChatGptLoginStart> {
    await this.closeActiveLogin();

    const loginId = randomUUID();
    const state = randomBytes(32).toString('base64url');
    const pkce = generatePkcePair();

    const server = createServer((request, response) => {
      void this.handleCallbackRequest(loginId, request, response);
    });

    const boundPort = await new Promise<number>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException): void => {
        server.removeListener('listening', onListening);
        if (error.code === 'EADDRINUSE') {
          reject(
            new AiError(
              'InvalidInput',
              `本地登录回调端口 ${this.callbackPort} 已被占用，请关闭其他正在登录的 Codex 或 ChatGPT 进程后重试`,
            ),
          );
          return;
        }
        reject(new AiError('TemporaryUnavailable'));
      };
      const onListening = (): void => {
        server.removeListener('error', onError);
        const address = server.address();
        if (address === null || typeof address === 'string') {
          reject(new AiError('TemporaryUnavailable'));
          return;
        }
        resolve(address.port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.callbackPort, '127.0.0.1');
    });

    const redirectUri = `http://localhost:${boundPort}${CHATGPT_OAUTH_CALLBACK_PATH}`;
    const authorizeUrl = new URL(`${this.issuer}/oauth/authorize`);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('client_id', this.clientId);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('scope', CHATGPT_OAUTH_SCOPE);
    authorizeUrl.searchParams.set('code_challenge', pkce.challenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl.searchParams.set('id_token_add_organizations', 'true');
    authorizeUrl.searchParams.set('codex_cli_simplified_flow', 'true');
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('originator', CHATGPT_OAUTH_ORIGINATOR);

    const authUrl = authorizeUrl.href;
    if (!this.allowInsecureIssuerForTest && !isAllowedOpenAiAuthUrl(authUrl)) {
      await closeHttpServer(server);
      throw new AiError('Provider', 'invalid_response');
    }

    const timer = setTimeout(() => {
      if (this.activeLogin?.loginId === loginId) {
        void this.closeActiveLogin();
      }
    }, this.loginTimeoutMs);
    timer.unref?.();

    this.activeLogin = {
      loginId,
      state,
      codeVerifier: pkce.verifier,
      redirectUri,
      server,
      timer,
      closed: false,
    };

    return { loginId, authUrl };
  }

  private async handleCallbackRequest(
    loginId: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const session = this.activeLogin;
    if (session === null || session.closed || session.loginId !== loginId) {
      sendHtml(response, 410, FAILURE_HTML);
      return;
    }

    let requestUrl: URL;
    try {
      requestUrl = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      sendHtml(response, 400, FAILURE_HTML);
      return;
    }

    if (request.method !== 'GET' || requestUrl.pathname !== CHATGPT_OAUTH_CALLBACK_PATH) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not Found');
      return;
    }

    const receivedState = requestUrl.searchParams.get('state');
    const code = requestUrl.searchParams.get('code');
    const oauthError = requestUrl.searchParams.get('error');

    if (receivedState === null || !constantTimeStringEqual(receivedState, session.state)) {
      sendHtml(response, 400, FAILURE_HTML);
      return;
    }

    if (oauthError !== null || code === null || code.trim() === '') {
      sendHtml(response, 400, FAILURE_HTML);
      await this.closeActiveLogin(loginId);
      return;
    }

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: session.redirectUri,
      client_id: this.clientId,
      code_verifier: session.codeVerifier,
    });
    const exchanged = await this.postTokenForm(params);
    if (exchanged.kind !== 'ok') {
      sendHtml(response, 502, FAILURE_HTML);
      await this.closeActiveLogin(loginId);
      return;
    }

    const accessClaims = decodeJwtClaims(exchanged.payload.access_token);
    const idClaims = decodeJwtClaims(exchanged.payload.id_token);
    const accountId = accessClaims.accountId ?? idClaims.accountId;
    if (accountId === null || accessClaims.exp === null) {
      sendHtml(response, 502, FAILURE_HTML);
      await this.closeActiveLogin(loginId);
      return;
    }

    const record: StoredChatGptAuth = {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        id_token: exchanged.payload.id_token,
        access_token: exchanged.payload.access_token,
        refresh_token: exchanged.payload.refresh_token,
        account_id: accountId,
      },
      last_refresh: new Date(this.now()).toISOString(),
    };

    try {
      this.authGeneration += 1;
      await writeStoredChatGptAuth(this.codexHome, record);
    } catch {
      sendHtml(response, 500, FAILURE_HTML);
      await this.closeActiveLogin(loginId);
      return;
    }

    this.onAuthChanged?.();
    sendHtml(response, 200, SUCCESS_HTML);
    await this.closeActiveLogin(loginId);
  }

  async cancelLogin(loginId: string): Promise<void> {
    if (loginId.trim() === '') {
      return;
    }
    await this.closeActiveLogin(loginId);
  }

  async logout(): Promise<void> {
    this.authGeneration += 1;
    await this.closeActiveLogin();
    await clearStoredChatGptAuth(this.codexHome);
    this.onAuthChanged?.();
  }

  async stop(): Promise<void> {
    await this.closeActiveLogin();
  }

  private async closeActiveLogin(expectedLoginId?: string): Promise<void> {
    const session = this.activeLogin;
    if (session === null) {
      return;
    }
    if (expectedLoginId !== undefined && session.loginId !== expectedLoginId) {
      return;
    }
    session.closed = true;
    this.activeLogin = null;
    clearTimeout(session.timer);
    await closeHttpServer(session.server);
  }
}

export function isAllowedOpenAiAuthUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname;
    return (
      url.protocol === 'https:' &&
      (host === 'openai.com' ||
        host.endsWith('.openai.com') ||
        host === 'chatgpt.com' ||
        host.endsWith('.chatgpt.com')) &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader !== null && /^\d+$/u.test(lengthHeader) && Number(lengthHeader) > maxBytes) {
    return null;
  }
  const body = response.body;
  if (body === null) {
    return '';
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

function closeHttpServer(server: Server): Promise<void> {
  return new Promise<void>(resolve => {
    try {
      server.close(() => resolve());
      server.closeAllConnections?.();
    } catch {
      resolve();
    }
  });
}
