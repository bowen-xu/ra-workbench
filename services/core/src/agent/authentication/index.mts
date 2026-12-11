// Original core/agent/authentication/mod.rs, c54f796: fixed native ChatGPT authentication bridge.
// Credentials remain private native capabilities, never Agent wire/DTO content.
import { createHash } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { CodexAppServerManager, type WatchValue } from '../../ai/codex-app-server.mts';
import { MODELS_URL, validCatalogVersion } from '../../ai/codex-model-catalog/index.mts';
import { setSensitiveHeader } from '../../runtime/sensitive-headers.mts';

const RESPONSE_URL = 'https://chatgpt.com/backend-api/codex/responses';
const COMPACT_URL = RESPONSE_URL + '/compact';
const MAX_TOKEN_BYTES = 32768;
const MESSAGES = {
  Unavailable: 'authentication bridge unavailable',
  Unsupported: 'managed ChatGPT authentication is required',
  InvalidCredential: 'authentication response is unusable',
  Revoked: 'authentication lease expired or was revoked',
  Destination: 'credential destination is not permitted',
} as const;

export class AuthenticationError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'AuthenticationError';
  }
}
export type CredentialFuture = Promise<ChatGptLease>;

export interface ChatGptCredentialSource {
  acquire(): CredentialFuture;
}

export class AgentChatGptAuthentication implements ChatGptCredentialSource {
  constructor(readonly bridge: CodexAppServerManager) { }
  static new(bridge: CodexAppServerManager): AgentChatGptAuthentication {
    return new AgentChatGptAuthentication(bridge);
  }
  async acquire(): CredentialFuture {
    await using operation = await this.bridge.authLock.lock();
    const epoch = this.bridge.authEpoch, identity = epoch.borrow();
    let response;
    try {
      response = await this.bridge.authStatus();
    } catch {
      throw new AuthenticationError('Unavailable');
    }
    const lease = ChatGptLease.fromResponse(response, epoch, identity, BigInt(Date.now()));
    lease.check();
    return lease;
  }
}

interface AccessClaims {
  exp: bigint;
  account: {
    chatgpt_account_id: string;
    chatgpt_account_is_fedramp: boolean;
  };
}
const ClaimsSerde = defineSerde<{
  exp: bigint;
  'https://api.openai.com/auth': AccessClaims['account'];
}>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    exp: { shape: { kind: 'u64' } },
    'https://api.openai.com/auth': {
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          chatgpt_account_id: { shape: { kind: 'string' } },
          chatgpt_account_is_fedramp: { shape: { kind: 'bool' }, default: false },
        },
      },
    },
  },
});
const monotonicNow = (): bigint => process.hrtime.bigint();
/** No raw-token getter, serialization or clone. All headers remain private. */
export class ChatGptLease {
  readonly #authorization: string;
  readonly #account: string;
  private constructor(authorization: string, account: string, readonly epoch: WatchValue<string>, readonly accountScope: string, readonly identity: string, readonly deadline: bigint, readonly admissionDeadline: bigint) {
    this.#authorization = authorization;
    this.#account = account;
  }
  scopeId(): string {
    return this.accountScope;
  }
  static fromResponse(response: unknown, epoch: WatchValue<string>, identity: string, nowMs: bigint): ChatGptLease {
    const value = response as Record<string, unknown>;
    if (value === null || typeof value !== 'object' || value.authMethod !== 'chatgpt' || value.requiresOpenaiAuth !== true) {
      throw new AuthenticationError('Unsupported');
    }
    const token = value.authToken;
    if (typeof token !== 'string' || token === '' || Buffer.byteLength(token) > MAX_TOKEN_BYTES) {
      throw new AuthenticationError('InvalidCredential');
    }
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some(part => part === '')) {
      throw new AuthenticationError('InvalidCredential');
    }
    // Routing/expiry hints from our trusted bridge, not JWT signature verification.
    const payload = parts[1]!;
    if (!/^[A-Za-z0-9_-]+$/.test(payload) || payload.length % 4 === 1) {
      throw new AuthenticationError('InvalidCredential');
    }
    const decoded = Buffer.from(payload, 'base64url');
    if (decoded.toString('base64url') !== payload) {
      throw new AuthenticationError('InvalidCredential');
    }
    let claims: AccessClaims;
    try {
      const raw = ClaimsSerde.decode(decoded);
      claims = { exp: raw.exp, account: raw['https://api.openai.com/auth'] };
    } catch {
      throw new AuthenticationError('InvalidCredential');
    }
    if (claims.account.chatgpt_account_is_fedramp) {
      throw new AuthenticationError('Unsupported');
    }
    const account = claims.account.chatgpt_account_id;
    if (account === '' || Buffer.byteLength(account) > 256 || !/^[A-Za-z0-9_-]+$/.test(account)) {
      throw new AuthenticationError('InvalidCredential');
    }
    if (nowMs < 0n)
      throw new AuthenticationError('InvalidCredential');
    const seconds = nowMs / 1000n;
    const threshold = seconds + 30n > 0xffffffffffffffffn ? 0xffffffffffffffffn : seconds + 30n;
    if (claims.exp <= threshold)
      throw new AuthenticationError('Revoked');
    const remaining = claims.exp - threshold;
    const authorization = 'Bearer ' + token;
    try {
      const headers = new Headers();
      headers.set('authorization', authorization);
      headers.set('chatgpt-account-id', account);
    } catch {
      throw new AuthenticationError('InvalidCredential');
    }
    const monotonic = monotonicNow();
    const deadline = monotonic + remaining * 1000000000n;
    // Original monotonic Instant::checked_add cannot overflow its platform seconds.
    if (deadline / 1000000000n > 0x7fffffffffffffffn) {
      throw new AuthenticationError('InvalidCredential');
    }
    return new ChatGptLease(authorization, account, epoch, stableAccountScope(account), identity, deadline, monotonic + (remaining < 60n ? remaining : 60n) * 1000000000n);
  }
  check(): void {
    if (this.epoch.isClosed() || this.epoch.borrow() !== this.identity || monotonicNow() >= this.deadline) {
      throw new AuthenticationError('Revoked');
    }
  }
  authorize(request: Request): void {
    this.check();
    if (monotonicNow() >= this.admissionDeadline) {
      throw new AuthenticationError('Revoked');
    }
    if (request.method !== 'POST' || ![RESPONSE_URL, COMPACT_URL].includes(request.url)) {
      throw new AuthenticationError('Destination');
    }
    setSensitiveHeader(request.headers, 'authorization', this.#authorization);
    setSensitiveHeader(request.headers, 'chatgpt-account-id', this.#account);
  }
  authorizeCatalog(request: Request, clientVersion: string): void {
    this.check();
    let expected: URL;
    try {
      expected = new URL(MODELS_URL);
      expected.searchParams.append('client_version', clientVersion);
    } catch {
      throw new AuthenticationError('Destination');
    }
    if (monotonicNow() >= this.admissionDeadline) {
      throw new AuthenticationError('Revoked');
    }
    if (!validCatalogVersion(clientVersion) || request.method !== 'GET' || request.url !== expected.href) {
      throw new AuthenticationError('Destination');
    }
    setSensitiveHeader(request.headers, 'authorization', this.#authorization);
    setSensitiveHeader(request.headers, 'chatgpt-account-id', this.#account);
  }
  async revoked(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted)
      throw signal.reason;
    try {
      this.check();
    } catch {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let subscription: Disposable | undefined;
      let closedSubscription: Disposable | undefined;
      let finished = false;
      const cleanup = (): void => {
        clearTimeout(timer);
        subscription?.[Symbol.dispose]();
        closedSubscription?.[Symbol.dispose]();
        signal?.removeEventListener('abort', abort);
      };
      const done = (): void => {
        if (!finished) {
          finished = true;
          cleanup();
          resolve();
        }
      };
      const abort = (): void => {
        if (!finished) {
          finished = true;
          cleanup();
          reject(signal?.reason);
        }
      };
      const check = (): void => {
        if (finished)
          return;
        clearTimeout(timer);
        try {
          this.check();
        } catch {
          done();
          return;
        }
        const nanos = this.deadline - monotonicNow();
        const ms = (nanos + 999999n) / 1000000n;
        timer = setTimeout(check, Number(ms > 2147483647n ? 2147483647n : ms < 0n ? 0n : ms));
      };
      subscription = this.epoch.subscribe(check);
      closedSubscription = this.epoch.subscribeClosed(done);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        abort();
      } else {
        check();
      }
    });
  }
}
/** Exact domain-separated SHA256 first 16 bytes; retain raw UUID bytes without setting version/variant bits. */
export function stableAccountScope(account: string): string {
  const hex = createHash('sha256').update('research-assistant/chatgpt-account-scope/v1\0').update(account, 'utf8').digest('hex').slice(0, 32);
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}
