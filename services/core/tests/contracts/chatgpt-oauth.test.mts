import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { CodexAppServerManager } from '../../src/ai/codex-app-server.mts';
import {
  CHATGPT_OAUTH_CALLBACK_PATH,
  CHATGPT_OAUTH_CLIENT_ID,
  CHATGPT_OAUTH_ORIGINATOR,
  CHATGPT_OAUTH_SCOPE,
  decodeJwtClaims,
  generatePkcePair,
  isAllowedOpenAiAuthUrl,
  type StoredChatGptAuth,
} from '../../src/ai/chatgpt-oauth.mts';
import { AiError } from '../../src/ai/error.mts';
import { AgentChatGptAuthentication, AuthenticationError } from '../../src/agent/authentication/index.mts';

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.synthetic-signature`;
}

function makeAccessToken(options: { expSeconds: number; accountId: string; planType?: string }): string {
  return makeJwt({
    exp: options.expSeconds,
    'https://api.openai.com/auth': {
      chatgpt_account_id: options.accountId,
      ...(options.planType !== undefined ? { chatgpt_plan_type: options.planType } : {}),
    },
  });
}

function makeIdToken(options: { email: string; accountId: string; planType?: string }): string {
  return makeJwt({
    email: options.email,
    'https://api.openai.com/auth': {
      chatgpt_account_id: options.accountId,
      ...(options.planType !== undefined ? { chatgpt_plan_type: options.planType } : {}),
    },
  });
}

async function createTempCodexHome(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ra-chatgpt-oauth-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'codex');
}

async function startMockTokenServer(
  t: TestContext,
  handler: (body: URLSearchParams, request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
): Promise<{ readonly baseUrl: string }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    request.on('end', () => {
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      void Promise.resolve(handler(form, request, response));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  t.after(
    () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  );
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  return { baseUrl: `http://127.0.0.1:${address.port}` };
}

test('PKCE pair, JWT claim decoding, and OpenAI auth URL whitelist enforce invariants', () => {
  const pkce = generatePkcePair();
  assert.ok(pkce.verifier.length >= 43);
  assert.equal(createHash('sha256').update(pkce.verifier, 'ascii').digest('base64url'), pkce.challenge);

  const token = makeIdToken({ email: 'researcher@example.edu', accountId: 'acct_123', planType: 'plus' });
  assert.deepEqual(decodeJwtClaims(token), {
    exp: null,
    email: 'researcher@example.edu',
    planType: 'plus',
    accountId: 'acct_123',
  });
  assert.deepEqual(decodeJwtClaims('not-a-jwt'), { exp: null, email: null, planType: null, accountId: null });

  assert.equal(isAllowedOpenAiAuthUrl('https://auth.openai.com/oauth/authorize?client_id=x'), true);
  assert.equal(isAllowedOpenAiAuthUrl('https://chatgpt.com/auth/login'), true);
  assert.equal(isAllowedOpenAiAuthUrl('http://auth.openai.com/oauth/authorize'), false);
  assert.equal(isAllowedOpenAiAuthUrl('https://evil-openai.com/oauth/authorize'), false);
  assert.equal(isAllowedOpenAiAuthUrl('https://user:pass@auth.openai.com/oauth/authorize'), false);
});

test('full PKCE OAuth flow saves auth.json, reports account status, and authorizes Agent ChatGPT leases without any codex binary', async t => {
  const codexHome = await createTempCodexHome(t);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const issuedAccessToken = makeAccessToken({
    expSeconds: nowSeconds + 3600,
    accountId: 'acct_pkce_01',
    planType: 'plus',
  });
  const issuedIdToken = makeIdToken({
    email: 'scientist@example.org',
    accountId: 'acct_pkce_01',
    planType: 'plus',
  });

  const tokenRequests: URLSearchParams[] = [];
  const issuer = await startMockTokenServer(t, (form, request, response) => {
    assert.equal(request.url, '/oauth/token');
    assert.equal(request.method, 'POST');
    tokenRequests.push(form);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        access_token: issuedAccessToken,
        refresh_token: 'rt_initial_01',
        id_token: issuedIdToken,
      }),
    );
  });

  const manager = new CodexAppServerManager('/nonexistent/codex-binary', codexHome, join(codexHome, 'work'), '0.8.3', {
    issuer: issuer.baseUrl,
    callbackPort: 0,
    allowInsecureIssuerForTest: true,
  });
  t.after(() => manager[Symbol.asyncDispose]());

  // Unauthenticated state never demands a bundled codex binary.
  const initialStatus = await manager.accountStatus();
  assert.deepEqual(initialStatus, {
    runtimeAvailable: true,
    configured: false,
    authType: '',
    email: null,
    planType: null,
  });

  const started = await manager.startLogin();
  assert.ok(started.loginId.length > 0);
  const authUrl = new URL(started.authUrl);
  assert.equal(authUrl.pathname, '/oauth/authorize');
  assert.equal(authUrl.searchParams.get('response_type'), 'code');
  assert.equal(authUrl.searchParams.get('client_id'), CHATGPT_OAUTH_CLIENT_ID);
  assert.equal(authUrl.searchParams.get('scope'), CHATGPT_OAUTH_SCOPE);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authUrl.searchParams.get('id_token_add_organizations'), 'true');
  assert.equal(authUrl.searchParams.get('codex_cli_simplified_flow'), 'true');
  assert.equal(authUrl.searchParams.get('originator'), CHATGPT_OAUTH_ORIGINATOR);

  const redirectUri = authUrl.searchParams.get('redirect_uri');
  const state = authUrl.searchParams.get('state');
  const codeChallenge = authUrl.searchParams.get('code_challenge');
  assert.ok(redirectUri && state && codeChallenge);
  assert.equal(new URL(redirectUri).pathname, CHATGPT_OAUTH_CALLBACK_PATH);

  // Unknown path returns 404 without terminating the login session.
  const notFound = await fetch(new URL('/wrong-path', redirectUri));
  assert.equal(notFound.status, 404);

  // Mismatched CSRF state is rejected with 400 and does not write auth.json.
  const badState = await fetch(`${redirectUri}?code=auth_code_1&state=tampered`);
  assert.equal(badState.status, 400);
  await assert.rejects(access(join(codexHome, 'auth.json')));

  // Valid callback completes PKCE exchange and persists auth.json atomically.
  const callback = await fetch(`${redirectUri}?code=auth_code_1&state=${encodeURIComponent(state)}`);
  assert.equal(callback.status, 200);
  assert.match(callback.headers.get('content-security-policy') ?? '', /default-src 'none'/);

  assert.equal(tokenRequests.length, 1);
  const tokenForm = tokenRequests[0]!;
  assert.equal(tokenForm.get('grant_type'), 'authorization_code');
  assert.equal(tokenForm.get('code'), 'auth_code_1');
  assert.equal(tokenForm.get('redirect_uri'), redirectUri);
  assert.equal(tokenForm.get('client_id'), CHATGPT_OAUTH_CLIENT_ID);
  const verifier = tokenForm.get('code_verifier');
  assert.ok(verifier);
  assert.equal(createHash('sha256').update(verifier, 'ascii').digest('base64url'), codeChallenge);

  const storedPath = join(codexHome, 'auth.json');
  const storedRaw = JSON.parse(await readFile(storedPath, 'utf8')) as StoredChatGptAuth;
  assert.equal(storedRaw.auth_mode, 'chatgpt');
  assert.equal(storedRaw.OPENAI_API_KEY, null);
  assert.equal(storedRaw.tokens.access_token, issuedAccessToken);
  assert.equal(storedRaw.tokens.refresh_token, 'rt_initial_01');
  assert.equal(storedRaw.tokens.id_token, issuedIdToken);
  assert.equal(storedRaw.tokens.account_id, 'acct_pkce_01');
  if (process.platform !== 'win32') {
    const mode = (await stat(storedPath)).mode & 0o777;
    assert.equal(mode, 0o600);
  }

  const loggedInStatus = await manager.accountStatus();
  assert.deepEqual(loggedInStatus, {
    runtimeAvailable: true,
    configured: true,
    authType: 'chatgpt',
    email: 'scientist@example.org',
    planType: 'plus',
  });

  // AgentChatGptAuthentication produces a valid lease for the Responses endpoint.
  const auth = AgentChatGptAuthentication.new(manager);
  const lease = await auth.acquire();
  const outbound = new Request('https://chatgpt.com/backend-api/codex/responses', { method: 'POST' });
  lease.authorize(outbound);
  assert.equal(outbound.headers.get('authorization'), `Bearer ${issuedAccessToken}`);
  assert.equal(outbound.headers.get('chatgpt-account-id'), 'acct_pkce_01');

  // Logout deletes auth.json and immediately revokes the active lease.
  await manager.logout();
  await assert.rejects(access(storedPath));
  assert.throws(() => lease.check(), (error: unknown) => error instanceof AuthenticationError && error.kind === 'Revoked');
  assert.equal((await manager.accountStatus()).configured, false);
});

test('cancelLogin shuts down the callback listener immediately', async t => {
  const codexHome = await createTempCodexHome(t);
  const manager = new CodexAppServerManager('', codexHome, join(codexHome, 'work'), '0.8.3', {
    issuer: 'http://127.0.0.1:9',
    callbackPort: 0,
    allowInsecureIssuerForTest: true,
  });
  t.after(() => manager[Symbol.asyncDispose]());

  const started = await manager.startLogin();
  const redirectUri = new URL(started.authUrl).searchParams.get('redirect_uri')!;
  await manager.cancelLogin(started.loginId);
  await assert.rejects(fetch(redirectUri));
});

test('concurrent near-expiry authStatus calls coalesce into a single refresh_token exchange', async t => {
  const codexHome = await createTempCodexHome(t);
  const nowMs = Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);
  const expiringToken = makeAccessToken({ expSeconds: nowSeconds + 120, accountId: 'acct_refresh_01', planType: 'pro' });
  const freshToken = makeAccessToken({ expSeconds: nowSeconds + 7200, accountId: 'acct_refresh_01', planType: 'pro' });
  const idToken = makeIdToken({ email: 'lab@example.edu', accountId: 'acct_refresh_01', planType: 'pro' });

  await writeFile(
    join(codexHome, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        id_token: idToken,
        access_token: expiringToken,
        refresh_token: 'rt_old_1',
        account_id: 'acct_refresh_01',
      },
      last_refresh: new Date(nowMs - 60_000).toISOString(),
    }),
  ).catch(async () => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(codexHome, { recursive: true });
    await writeFile(
      join(codexHome, 'auth.json'),
      JSON.stringify({
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        tokens: {
          id_token: idToken,
          access_token: expiringToken,
          refresh_token: 'rt_old_1',
          account_id: 'acct_refresh_01',
        },
        last_refresh: new Date(nowMs - 60_000).toISOString(),
      }),
    );
  });

  let refreshCount = 0;
  const issuer = await startMockTokenServer(t, async (form, _request, response) => {
    refreshCount += 1;
    assert.equal(form.get('grant_type'), 'refresh_token');
    assert.equal(form.get('refresh_token'), 'rt_old_1');
    assert.equal(form.get('client_id'), CHATGPT_OAUTH_CLIENT_ID);
    await new Promise(resolve => setTimeout(resolve, 40));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        access_token: freshToken,
        refresh_token: 'rt_rotated_2',
      }),
    );
  });

  const manager = new CodexAppServerManager('', codexHome, join(codexHome, 'work'), '0.8.3', {
    issuer: issuer.baseUrl,
    allowInsecureIssuerForTest: true,
    now: () => nowMs,
  });
  t.after(() => manager[Symbol.asyncDispose]());

  const [first, second, third] = await Promise.all([manager.authStatus(), manager.authStatus(), manager.authStatus()]);
  assert.equal(refreshCount, 1);
  assert.equal(first.authToken, freshToken);
  assert.equal(second.authToken, freshToken);
  assert.equal(third.authToken, freshToken);

  const persisted = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8')) as StoredChatGptAuth;
  assert.equal(persisted.tokens.access_token, freshToken);
  assert.equal(persisted.tokens.refresh_token, 'rt_rotated_2');
  assert.equal(persisted.tokens.id_token, idToken);
});

test('permanent refresh failure clears auth.json while transient errors keep a still-usable token', async t => {
  const codexHome = await createTempCodexHome(t);
  const { mkdir } = await import('node:fs/promises');
  await mkdir(codexHome, { recursive: true });
  const nowMs = Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);
  const stillUsableToken = makeAccessToken({ expSeconds: nowSeconds + 120, accountId: 'acct_err_01' });

  const seed = async (): Promise<void> => {
    await writeFile(
      join(codexHome, 'auth.json'),
      JSON.stringify({
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        tokens: {
          id_token: makeIdToken({ email: 'user@example.org', accountId: 'acct_err_01' }),
          access_token: stillUsableToken,
          refresh_token: 'rt_err_1',
          account_id: 'acct_err_01',
        },
        last_refresh: new Date(nowMs - 60_000).toISOString(),
      }),
    );
  };

  let mode: 'transient' | 'permanent' = 'transient';
  const issuer = await startMockTokenServer(t, (_form, _request, response) => {
    if (mode === 'transient') {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'temporarily_unavailable' }));
      return;
    }
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'invalid_grant' }));
  });

  const manager = new CodexAppServerManager('', codexHome, join(codexHome, 'work'), '0.8.3', {
    issuer: issuer.baseUrl,
    allowInsecureIssuerForTest: true,
    now: () => nowMs,
  });
  t.after(() => manager[Symbol.asyncDispose]());

  await seed();
  const transientStatus = await manager.authStatus();
  assert.equal(transientStatus.authMethod, 'chatgpt');
  assert.equal(transientStatus.authToken, stillUsableToken);

  mode = 'permanent';
  const permanentStatus = await manager.authStatus();
  assert.equal(permanentStatus.authMethod, null);
  assert.equal(permanentStatus.authToken, null);
  await assert.rejects(access(join(codexHome, 'auth.json')));
});

test('logout during an in-flight refresh prevents stale refreshed tokens from clobbering logged-out state', async t => {
  const codexHome = await createTempCodexHome(t);
  const { mkdir } = await import('node:fs/promises');
  await mkdir(codexHome, { recursive: true });
  const nowMs = Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);
  const expiringToken = makeAccessToken({ expSeconds: nowSeconds + 120, accountId: 'acct_race_01' });
  const staleFreshToken = makeAccessToken({ expSeconds: nowSeconds + 3600, accountId: 'acct_race_01' });

  await writeFile(
    join(codexHome, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        id_token: makeIdToken({ email: 'race@example.org', accountId: 'acct_race_01' }),
        access_token: expiringToken,
        refresh_token: 'rt_race_1',
        account_id: 'acct_race_01',
      },
      last_refresh: new Date(nowMs - 60_000).toISOString(),
    }),
  );

  const requestStarted = Promise.withResolvers<void>();
  const allowResponse = Promise.withResolvers<void>();
  const issuer = await startMockTokenServer(t, async (_form, _request, response) => {
    requestStarted.resolve();
    await allowResponse.promise;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ access_token: staleFreshToken, refresh_token: 'rt_race_2' }));
  });

  const manager = new CodexAppServerManager('', codexHome, join(codexHome, 'work'), '0.8.3', {
    issuer: issuer.baseUrl,
    allowInsecureIssuerForTest: true,
    now: () => nowMs,
  });
  t.after(() => manager[Symbol.asyncDispose]());

  const pendingRefresh = manager.authStatus();
  const raceResult = await Promise.race([
    requestStarted.promise.then(() => 'started' as const),
    pendingRefresh.then(() => 'finished_early' as const),
  ]);
  assert.equal(raceResult, 'started');
  await manager.logout();
  allowResponse.resolve();

  const statusAfterRace = await pendingRefresh;
  assert.equal(statusAfterRace.authMethod, null);
  assert.equal(statusAfterRace.authToken, null);
  await assert.rejects(access(join(codexHome, 'auth.json')));
});

test('pre-existing official Codex CLI auth.json is accepted without re-login and EADDRINUSE surfaces an actionable error', async t => {
  const codexHome = await createTempCodexHome(t);
  const { mkdir } = await import('node:fs/promises');
  await mkdir(codexHome, { recursive: true });
  const nowSeconds = Math.floor(Date.now() / 1000);
  const existingToken = makeAccessToken({ expSeconds: nowSeconds + 3600, accountId: 'acct_legacy_01', planType: 'team' });
  await writeFile(
    join(codexHome, 'auth.json'),
    JSON.stringify({
      OPENAI_API_KEY: null,
      tokens: {
        id_token: makeIdToken({ email: 'legacy@example.com', accountId: 'acct_legacy_01', planType: 'team' }),
        access_token: existingToken,
        refresh_token: 'rt_legacy',
        account_id: 'acct_legacy_01',
      },
      last_refresh: new Date().toISOString(),
    }),
  );

  // Occupy an ephemeral port to verify actionable EADDRINUSE diagnostics.
  const blocker = createServer();
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', () => resolve());
  });
  t.after(
    () =>
      new Promise<void>(resolve => {
        blocker.close(() => resolve());
        blocker.closeAllConnections?.();
      }),
  );
  const blockerAddress = blocker.address();
  assert.ok(blockerAddress !== null && typeof blockerAddress !== 'string');

  const manager = new CodexAppServerManager('', codexHome, join(codexHome, 'work'), '0.8.3', {
    callbackPort: blockerAddress.port,
  });
  t.after(() => manager[Symbol.asyncDispose]());

  const account = await manager.accountStatus();
  assert.deepEqual(account, {
    runtimeAvailable: true,
    configured: true,
    authType: 'chatgpt',
    email: 'legacy@example.com',
    planType: 'team',
  });

  await assert.rejects(
    manager.startLogin(),
    (error: unknown) =>
      error instanceof AiError &&
      error.kind === 'InvalidInput' &&
      error.userMessage().includes(String(blockerAddress.port)),
  );
});
