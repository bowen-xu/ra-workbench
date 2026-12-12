// Original responses_transport.rs, c54f796. Owned HTTP/SSE; credential refresh is a single explicitly rejected pre-stream retry, never a paid-stream retry.
import { Agent } from 'undici';
import { ModelTransport, ModelError, checkModelSignal, type ModelCapabilities, type ModelRequest, type ModelStream, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { accounting, checkpoint, compaction_strategy } from '@research-assistant/agent-core/context';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { validateBaseUrl } from '../../ai/llm-configuration.mts';
import { HttpExchange } from '../../ai/provider/http-owner.mts';
import type { ChatGptCredentialSource, ChatGptLease } from '../authentication/index.mts';
import { ResponsesDecoder } from './responses-decoder.mts';
import { SseDecoder } from './sse.mts';
import { ResponsesEndpointKind, encodeResponsesRequest, encodeResponsesCompactionRequest } from './responses-request.mts';
import { ResponsesReceiptSink } from './responses-transport/receipts.mts';
import { captureRequest, validateChatgptScope, validateScope } from './responses-native.mts';
import type { CapturedResponsesInput, ResponsesRequestMetadata } from './responses-metadata.mts';
import * as metadata from './responses-transport/metadata.mts';
import * as compactionInput from './responses-transport/compaction-input.mts';
import * as reasoning from './responses-reasoning.mts';
import * as turnState from './responses-turn-state.mts';
import * as errors from './transport-error.mts';
import * as v2 from './responses-compaction.mts';
import * as legacy from './responses-legacy-compaction.mts';
import type { LegacyCompactionRetryPolicy } from './responses-legacy-retry.mts';

export { ResponsesReceiptSink, ResponsesEndpointKind };
export { ResponsesV2CompactionStrategy, retainedV2Inputs, validateV2Output } from './responses-compaction.mts';
export { ResponsesLegacyCompactionStrategy, validateLegacyOutput } from './responses-legacy-compaction.mts';
export { LegacyCompactionRetryPolicy } from './responses-legacy-retry.mts';
export { canonicalPosition as legacyCanonicalPosition } from './responses-transport/compaction-output.mts';
export const MAX_EVENT = 1024n * 1024n;
export const MAX_RESPONSE = 16n * 1024n * 1024n;
export const MAX_REQUEST = 32n * 1024n * 1024n;

export interface ResponsesReceipt {
  readonly request_id: string;
  readonly credential_scope_id: string;
  readonly requested_model: ModelIdentity;
  readonly model: ModelIdentity;
  readonly normalized_input: readonly JsonValue[];
  readonly authority_items: bigint | null;
  readonly input: readonly JsonValue[];
  readonly output: readonly JsonValue[];
}

export interface ResponsesTransportConfig {
  readonly credential_scope_id: string;
  readonly provider_id: string;
  readonly timeout: bigint;
  readonly service_tier: string | null;
  readonly capabilities: ModelCapabilities;
}
export type Authentication = {
  readonly kind: 'Platform';
  readonly header: string;
} | {
  readonly kind: 'ChatGpt' | 'SyntheticChatGpt';
  readonly source: ChatGptCredentialSource;
} | {
  readonly kind: 'SyntheticLease';
  readonly lease: ChatGptLease;
} | {
  readonly kind: 'Preview';
};

export interface PreviewResponsesWire {
  respond(request: Request): Promise<Response>;
}

export async function raceRevoked<T>(lease: ChatGptLease | null, action: () => Promise<T>, cancel: () => Promise<void>): Promise<T> {
  if (lease === null)
    return action();
  try {
    lease.check();
  } catch {
    throw new ModelError('Authentication');
  }
  const waiting = new AbortController(), pending = Promise.resolve().then(action);
  try {
    const winner = await Promise.race([
      lease.revoked(waiting.signal).then(() => ({ kind: 'revoked' } as const)),
      pending.then(value => ({ kind: 'value', value } as const), error => ({ kind: 'error', error } as const)),
    ]);
    if (winner.kind === 'revoked') {
      await cancel();
      await pending.catch(() => { });
      await cancel();
      throw new ModelError('Authentication');
    }
    if (winner.kind === 'error')
      throw winner.error;
    return winner.value;
  } finally {
    waiting.abort();
  }
}
// Node adapter retains the exact original send/body owner; it is shared by SSE and legacy JSON consumers.
export class OwnedHttpResponse implements AsyncDisposable {
  reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  #closing: Promise<void> | null = null;
  constructor(readonly response: Response, readonly exchange: HttpExchange, readonly owner: AbortController) { }
  async chunk(lease: ChatGptLease | null): Promise<Uint8Array | null> {
    try {
      return await raceRevoked(lease, async () => {
        this.reader ??= this.response.body?.getReader() ?? null;
        if (this.reader === null)
          return null;
        const result = await this.reader.read();
        return result.done ? null : result.value;
      }, () => this.close());
    } catch (error) {
      if (error instanceof ModelError)
        throw error;
      throw this.exchange.timedOut ? new ModelError('TimedOut') : errors.response(error);
    }
  }
  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      this.owner.abort();
      try {
        await this.reader?.cancel();
      } catch { }
      finally {
        this.reader?.releaseLock();
        this.reader = null;
        await this.exchange[Symbol.asyncDispose]();
      }
    });
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}

export class ResponsesTransport extends ModelTransport implements AsyncDisposable {
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return 'ResponsesTransport { private authentication and routing state }';
  }
  preview_wire: PreviewResponsesWire | null = null;
  readonly client: Agent;
  reasoning_summary: readonly [ModelIdentity, reasoning.ResponsesReasoningSummary] | null = null;
  turn_state: readonly [string, string] | null = null;
  private constructor(readonly config: ResponsesTransportConfig, readonly endpoint: string, readonly kind: ResponsesEndpointKind, public auth: Authentication, readonly receipts: ResponsesReceiptSink) {
    super();
    if (config.service_tier !== null && (config.provider_id !== 'openai' || !['fast', 'default'].includes(config.service_tier)) || config.timeout < 1000n || config.timeout > 300000n) {
      throw new ModelError('InvalidRequest');
    }
    try {
      this.client = new Agent({ connect: { timeout: Number(config.timeout < 15000n ? config.timeout : 15000n) } });
    } catch {
      throw new ModelError('Unavailable');
    }
  }
  static build(config: ResponsesTransportConfig, endpoint: string, kind: ResponsesEndpointKind, auth: Authentication, receipts: ResponsesReceiptSink) {
    return new ResponsesTransport(config, endpoint, kind, auth, receipts);
  }
  static preview(config: ResponsesTransportConfig, wire: PreviewResponsesWire, receipts: ResponsesReceiptSink) {
    if (config.provider_id !== 'openai' || isNilUuid(config.credential_scope_id)) {
      throw new ModelError('InvalidRequest');
    }
    const transport = this.build(config, 'https://agent-preview.invalid/responses', 'ChatGpt', { kind: 'Preview' }, receipts);
    transport.preview_wire = wire;
    return transport;
  }
  static platform(config: ResponsesTransportConfig, baseUrl: string, authorization: string, receipts: ResponsesReceiptSink) {
    try {
      validateBaseUrl(config.provider_id, baseUrl);
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (authorization === '')
      throw new ModelError('Authentication');
    if (isNilUuid(config.credential_scope_id))
      throw new ModelError('InvalidRequest');
    return this.build(config, `${rustTrim(baseUrl).replace(/\/+$/u, '')}/responses`, 'Platform', { kind: 'Platform', header: authorization }, receipts);
  }
  static chatgpt(config: ResponsesTransportConfig, auth: ChatGptCredentialSource, receipts: ResponsesReceiptSink) {
    if (config.provider_id !== 'openai')
      throw new ModelError('InvalidRequest');
    return this.build(config, 'https://chatgpt.com/backend-api/codex/responses', 'ChatGpt', { kind: 'ChatGpt', source: auth }, receipts);
  }
  static syntheticPlatform(config: ResponsesTransportConfig, baseUrl: string, receipts: ResponsesReceiptSink) {
    return this.build(config, `${baseUrl}/responses`, 'Platform', { kind: 'Platform', header: 'Bearer synthetic' }, receipts);
  }
  useSyntheticLease(lease: ChatGptLease) {
    this.auth = { kind: 'SyntheticLease', lease };
  }
  async acquireChatgptLease(): Promise<ChatGptLease | null> {
    switch (this.auth.kind) {
      case 'Platform':
      case 'Preview': return null;
      case 'SyntheticLease': return this.auth.lease;
      default: try {
        return await this.auth.source.acquire();
      } catch {
        throw new ModelError('Authentication');
      }
    }
  }
  canRefreshChatgptLease() {
    return this.auth.kind === 'ChatGpt' || this.auth.kind === 'SyntheticChatGpt';
  }
  authorize(request: Request, lease: ChatGptLease | null): void {
    switch (this.auth.kind) {
      case 'Platform':
        request.headers.set('authorization', this.auth.header);
        return;
      case 'ChatGpt':
        if (lease === null)
          throw new ModelError('Authentication');
        try {
          lease.authorize(request);
        } catch {
          throw new ModelError('Authentication');
        }
        return;
      case 'Preview':
        if (this.preview_wire === null)
          throw new ModelError('InvalidRequest');
        return;
      default: return;
    }
  }
  override supportsCompactionKind(_kind: compaction_strategy.CompactionKind) {
    return true;
  }
  override validateCompactionWindow(saved: checkpoint.ContextCheckpoint, request: ModelRequest) {
    return this.validateInstalledWindow(saved, request);
  }
  capabilities() {
    return structuredClone(this.config.capabilities);
  }
  override supportsNamespaceTools() {
    return this.kind === 'ChatGpt';
  }
  start(request: ModelRequest, signal?: AbortSignal) {
    return this.startOwned(request, false, signal);
  }
  override startTextCompaction(request: ModelRequest, signal?: AbortSignal) {
    return this.startOwnedInner(request, false, true, null, signal);
  }
  validateNativeHistoryScope(request: ModelRequest, account: string) {
    return this.kind === 'ChatGpt' ? validateChatgptScope(request, account) : validateScope(request, account);
  }
  requestBody(request: ModelRequest, compaction: boolean): Record<string, JsonValue> {
    if (request.model.providerId !== this.config.provider_id) {
      throw new ModelError('InvalidRequest');
    }
    if (!this.supportsNamespaceTools() && request.tools.some(tool => tool.namespace !== null)) {
      throw new ModelError('UnsupportedCapability');
    }
    const body = compaction ? encodeResponsesCompactionRequest(compactionInput.prepareRequest(request, this.capabilities().vision), this.capabilities(), this.kind) : encodeResponsesRequest(request, this.capabilities(), this.kind);
    if (this.config.service_tier !== null) {
      body.service_tier = this.config.service_tier === 'fast' ? 'priority' : 'default';
    }
    this.applyReasoningSummary(request.model, body);
    return body;
  }
  startOwned(request: ModelRequest, compaction: boolean, signal?: AbortSignal) {
    return this.startOwnedInner(request, compaction, false, null, signal);
  }
  async startOwnedInner(
    request: ModelRequest,
    compaction: boolean,
    textCompaction: boolean,
    inputAccounting: accounting.ContextAccounting | null,
    signal?: AbortSignal,
  ): Promise<ResponsesHttpStream> {
    checkModelSignal(signal);
    const body = this.requestBody(request, compaction);
    let lease = await this.acquireChatgptLease();
    const account = lease?.scopeId() ?? this.config.credential_scope_id;
    if (isNilUuid(account)) {
      throw new ModelError('Authentication');
    }
    this.validateNativeHistoryScope(request, account);
    if (!Array.isArray(body.input)) {
      throw new ModelError('InvalidRequest');
    }

    const normalized = structuredClone(body.input);
    const inputLen = BigInt(normalized.length) - (compaction ? 1n : 0n);
    if (inputLen < 0n) {
      throw new ModelError('InvalidRequest');
    }
    checkModelSignal(signal);

    const captured = captureRequest(request, inputLen, textCompaction, !compaction && !textCompaction);
    const requestMetadata = await this.prepareBodyInput(body, request, account, normalized, captured);
    checkModelSignal(signal);

    if (compaction) {
      compactionInput.budget.trimBody(body, request, inputAccounting);
      compactionInput.normalizeBody(body, this.capabilities().vision);
    } else {
      compactionInput.normalizeRestoredMedia(body, this.capabilities().vision);
    }

    const bytes = encodeBoundedResponsesBody(body);
    let retried = false;
    let owned: OwnedHttpResponse | null = null;

    try {
      for (;;) {
        const http = this.buildHttpRequest(request.requestId, bytes, lease, requestMetadata, account);
        owned = await this.executeWithLease(http, lease, this.config.timeout, signal);

        if (!retried && this.canRefreshChatgptLease() && [401, 403].includes(owned.response.status)) {
          await owned.close();
          owned = null;
          const refreshed = await this.acquireChatgptLease();
          if (refreshed === null || refreshed.scopeId() !== account) {
            throw new ModelError('Authentication');
          }
          lease = refreshed;
          retried = true;
          continue;
        }

        validateResponse(owned.response, this.kind);
        this.captureTurnState(owned.response, account);
        break;
      }

      const decoder = this.createStreamDecoder(request.model, account, compaction, owned.response);
      const stream = new ResponsesHttpStream(compaction, account, owned, lease, new SseDecoder(MAX_EVENT), decoder);
      owned = null;
      return stream;
    } finally {
      await owned?.close();
    }
  }

  private buildHttpRequest(
    requestId: string,
    body: Uint8Array<ArrayBuffer>,
    lease: ChatGptLease | null,
    requestMetadata: ResponsesRequestMetadata | null,
    account: string,
  ): Request {
    let http: Request;
    try {
      http = new Request(this.endpoint, {
        method: 'POST',
        headers: {
          accept: 'text/event-stream',
          'content-type': 'application/json',
          'X-Client-Request-Id': requestId,
        },
        body,
      });
    } catch {
      throw new ModelError('InvalidRequest');
    }
    this.authorize(http, lease);
    requestMetadata?.applyHeaders(http);
    this.applyTurnState(http, account);
    return http;
  }

  private createStreamDecoder(
    requestedModel: ModelIdentity,
    account: string,
    compaction: boolean,
    response: Response,
  ): ResponsesDecoder {
    let decoder = compaction
      ? ResponsesDecoder.forCompaction(this.config.provider_id, MAX_RESPONSE)
      : ResponsesDecoder.new({ model: structuredClone(requestedModel), account_scope: account }, MAX_RESPONSE, 128n);
    const serverModel = response.headers.get('openai-model');
    if (serverModel !== null && /^[\t\x20-\x7e]*$/u.test(serverModel)) {
      decoder = decoder.withServerModel(serverModel);
    }
    return decoder;
  }
  async execute(request: Request, timeout: bigint, signal?: AbortSignal): Promise<OwnedHttpResponse> {
    const exchange = new HttpExchange(timeout);
    const owner = new AbortController();
    const abort = () => owner.abort();
    if (signal?.aborted)
      owner.abort();
    signal?.addEventListener('abort', abort, { once: true });
    let retained = false;
    try {
      const operation = exchange.send(request, this.preview_wire !== null ? request => {
        const wire = this.preview_wire;
        if (wire === null)
          throw new ModelError('InvalidRequest');
        return wire.respond(request);
      } : request => {
        if (this.auth.kind === 'Preview')
          throw new ModelError('InvalidRequest');
        const init: RequestInit & {
          dispatcher: Agent;
        } = { redirect: 'manual', dispatcher: this.client };
        return fetch(request, init);
      });
      let response;
      try {
        try {
          response = await operation.run(owner.signal);
        } finally {
          await operation[Symbol.asyncDispose]();
        }
      } catch (error) {
        if (error instanceof ModelError)
          throw error;
        if (signal?.aborted)
          throw new ModelError('Canceled');
        throw exchange.timedOut ? new ModelError('TimedOut') : errors.request(error);
      }
      const owned = new OwnedHttpResponse(response, exchange, owner);
      retained = true;
      return owned;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (!retained) {
        owner.abort();
        await exchange[Symbol.asyncDispose]();
      }
    }
  }
  async executeWithLease(request: Request, lease: ChatGptLease | null, timeout: bigint, signal?: AbortSignal) {
    const owner = new AbortController(), abort = () => owner.abort();
    if (signal?.aborted)
      abort();
    signal?.addEventListener('abort', abort, { once: true });
    let response: OwnedHttpResponse | null = null;
    try {
      return await raceRevoked(lease, async () => response = await this.execute(request, timeout, owner.signal), async () => {
        owner.abort();
        await response?.close();
      });
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }
  withReasoningSummary(model: ModelIdentity, summary: reasoning.ResponsesReasoningSummary | null) {
    return reasoning.withReasoningSummary(this, model, summary);
  }
  applyReasoningSummary(model: ModelIdentity, body: Record<string, JsonValue>) {
    return reasoning.applyReasoningSummary(this, model, body);
  }
  captureTurnState(response: Response, account: string) {
    return turnState.captureTurnState(this, response, account);
  }
  applyTurnState(request: Request, account: string) {
    return turnState.applyTurnState(this, request, account);
  }
  prepareBodyInput(body: Record<string, JsonValue>, request: ModelRequest, account: string, input: readonly JsonValue[], captured: CapturedResponsesInput) {
    return metadata.prepareBodyInput(this, body, request, account, input, captured);
  }
  validateInstalledWindow(saved: checkpoint.ContextCheckpoint, request: ModelRequest) {
    return v2.validateInstalledWindow(this, saved, request);
  }
  compactJson(request: compaction_strategy.CompactionRequest, retry: LegacyCompactionRetryPolicy, inputAccounting: accounting.ContextAccounting | null, signal?: AbortSignal) {
    return legacy.compactJson(this, request, retry, inputAccounting, signal);
  }
  compactJsonAttempt(request: legacy.FrozenCompactHttpRequest, account: string, state: legacy.CompactAttemptState, maxResultBytes: bigint, signal?: AbortSignal) {
    return legacy.compactJsonAttempt(this, request, account, state, maxResultBytes, signal);
  }
  async [Symbol.asyncDispose]() {
    await this.client.close();
  }
}

function encodeBoundedResponsesBody(body: Record<string, JsonValue>): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = encodeCanonicalJsonValue(body);
  } catch {
    throw new ModelError('InvalidRequest');
  }
  if (BigInt(bytes.length) > MAX_REQUEST) {
    throw new ModelError('BudgetExceeded');
  }
  return bytes;
}

export async function revoked(lease: ChatGptLease | null, signal?: AbortSignal): Promise<void> {
  if (lease !== null)
    return lease.revoked(signal);
  await new Promise<void>((_resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
    } else {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }
  });
}

export function validateStatus(response: Response): void {
  if (response.ok)
    return;
  throw response.status === 401 || response.status === 403 ? new ModelError('HttpAuthentication', response.status) : response.status === 429 ? new ModelError('HttpRateLimited', response.status) : new ModelError('UnexpectedStatus', response.status);
}

export function validateResponse(response: Response, kind: ResponsesEndpointKind): void {
  validateStatus(response);
  const type = rustTrim((response.headers.get('content-type') ?? '').split(';')[0] ?? '');
  const omitted = kind === 'ChatGpt' && !response.headers.has('content-type');
  if (!omitted && type.toLowerCase() !== 'text/event-stream') {
    throw new ModelError('InvalidStream');
  }
  const length = response.headers.get('content-length');
  if (length !== null && /^\d+$/u.test(length) && BigInt(length) > MAX_RESPONSE) {
    throw new ModelError('BudgetExceeded');
  }
}

export class ResponsesHttpStream implements ModelStream, AsyncDisposable {
  compaction_output: JsonValue | null = null;
  events: ModelStreamEvent[] = [];
  pending_data: string[] = [];
  pending_error: ModelError | null = null;
  received = 0n;
  failed = false;
  constructor(readonly compaction: boolean, readonly credential_scope_id: string, public response: OwnedHttpResponse | null, readonly lease: ChatGptLease | null, readonly sse: SseDecoder, readonly decoder: ResponsesDecoder) { }
  async readNext(): Promise<ModelStreamEvent | null> {
    for (;;) {
      const event = this.events.shift();
      if (event !== undefined)
        return event;
      const data = this.pending_data.shift();
      if (data !== undefined) {
        await this.decodeData(data);
        continue;
      }
      if (this.pending_error !== null) {
        const error = this.pending_error;
        this.pending_error = null;
        throw error;
      }
      if (this.response === null)
        return null;
      const bytes = await this.response.chunk(this.lease);
      if (bytes === null)
        throw new ModelError('IncompleteStream');
      const remaining = MAX_RESPONSE > this.received ? MAX_RESPONSE - this.received : 0n;
      const accepted = BigInt(bytes.length) < remaining ? BigInt(bytes.length) : remaining;
      this.received += accepted;
      const [frames, error] = this.sse.feedPartial(bytes.subarray(0, Number(accepted)));
      this.pending_data.push(...frames);
      this.pending_error = error ?? (accepted < BigInt(bytes.length) ? new ModelError('BudgetExceeded') : null);
    }
  }
  async decodeData(data: string): Promise<void> {
    const events = this.decoder.decode(data);
    if (events.some(event => event.kind === 'completed')) {
      await this.response?.close();
      this.response = null;
      this.pending_data = [];
      this.pending_error = null;
      if (this.compaction) {
        this.compaction_output = this.decoder.takeCompletedCompaction();
      } else {
        this.decoder.takeCompletedOutput();
      }
    }
    this.events.push(...events);
  }
  async next(signal?: AbortSignal): Promise<ModelStreamEvent | null> {
    if (this.failed)
      throw new ModelError('InvalidStream');
    const cancel = () => this.response?.owner.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (signal?.aborted) {
        cancel();
        throw new ModelError('Canceled');
      }
      const value = await raceRevoked(this.lease, () => this.readNext(), async () => {
        await this.response?.close();
        this.response = null;
      });
      if (signal?.aborted)
        throw new ModelError('Canceled');
      return value;
    } catch (error) {
      this.failed = true;
      this.events = [];
      this.pending_data = [];
      this.pending_error = null;
      await this.response?.close();
      this.response = null;
      if (signal?.aborted)
        throw new ModelError('Canceled');
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
  async [Symbol.asyncDispose]() {
    this.events = [];
    this.pending_data = [];
    this.pending_error = null;
    await this.response?.close();
    this.response = null;
  }
}
