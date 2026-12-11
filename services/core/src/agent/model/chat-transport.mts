// Original model/chat_transport.rs, c54f796. Owned Chat SSE HTTP; no detached reader, retry, redirect, or reconnect.
import { Agent } from 'undici';
import { ModelTransport, ModelError, checkModelSignal, type ModelCapabilities, type ModelRequest, type ModelStream, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { checkpoint } from '@research-assistant/agent-core/context';
import { ownedValueEqual, rustTrim } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { validateBaseUrl } from '../../ai/llm-configuration.mts';
import { HttpExchange } from '../../ai/provider/http-owner.mts';
import { ChatDecoder } from './chat-decoder.mts';
import { SseDecoder } from './sse.mts';
import { apply, type ChatRequestPolicy } from './chat-policy.mts';
import { encode, encodeWithDeveloperRole, type OutputTokenParameter } from './chat-request.mts';
import * as transportError from './transport-error.mts';

export interface ChatTransportConfig {
  readonly request_policy: ChatRequestPolicy;
  readonly provider_id: string;
  readonly base_url: string;
  readonly timeout: bigint;
  readonly capabilities: ModelCapabilities;
  readonly output_token_parameter: OutputTokenParameter;
}
export const MAX_EVENT_BYTES = 1024n * 1024n;
export const MAX_RESPONSE_BYTES = 16n * 1024n * 1024n;
export const MAX_REQUEST_BYTES = 32n * 1024n * 1024n;
export const MAX_TOOL_CALLS = 128n;

export class ChatTransport extends ModelTransport implements AsyncDisposable {
  developer_model: ModelIdentity | null = null;
  readonly client: Agent;
  readonly #authorization: string;
  private constructor(readonly config: ChatTransportConfig, authorization: string, readonly endpoint: string) {
    super();
    if (config.timeout < 1000n || config.timeout > 300000n) {
      throw new ModelError('InvalidRequest');
    }
    if (authorization === '')
      throw new ModelError('Authentication');
    try {
      new Headers({ authorization });
      this.client = new Agent({ connect: { timeout: Number(config.timeout < 15000n ? config.timeout : 15000n) } });
    } catch {
      throw new ModelError('Unavailable');
    }
    this.#authorization = authorization;
  }
  static new(config: ChatTransportConfig, authorization: string) {
    try {
      validateBaseUrl(config.provider_id, config.base_url);
    } catch {
      throw new ModelError('InvalidRequest');
    }
    return this.build(config, authorization, `${rustTrim(config.base_url).replace(/\/+$/u, '')}/chat/completions`);
  }
  static build(config: ChatTransportConfig, authorization: string, endpoint: string) {
    return new ChatTransport(config, authorization, endpoint);
  }
  withDeveloperRole(model: ModelIdentity) {
    if (model.providerId !== this.config.provider_id || rustTrim(model.modelId) === '') {
      throw new ModelError('InvalidRequest');
    }
    this.developer_model = structuredClone(model);
    return this;
  }
  encode(request: ModelRequest): Record<string, JsonValue> {
    if (this.developer_model !== null) {
      if (!ownedValueEqual(this.developer_model, request.model)) {
        throw new ModelError('UnsupportedCapability');
      }
      return encodeWithDeveloperRole(request, this.capabilities(), this.config.output_token_parameter, true);
    }
    return encode(request, this.capabilities(), this.config.output_token_parameter);
  }
  capabilities() {
    return structuredClone(this.config.capabilities);
  }
  override async validateCompactionWindow(saved: checkpoint.ContextCheckpoint, request: ModelRequest): Promise<void> {
    if (!['text_summary', 'reset_window'].includes(saved.output.kind) || saved.credential_scope_id !== null) {
      throw new ModelError('UnsupportedCapability');
    }
    try {
      checkpoint.validateContextCheckpoint(saved, (1n << 64n) - 1n);
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (request.model.providerId !== this.config.provider_id) {
      throw new ModelError('InvalidRequest');
    }
    const body = this.encode(request);
    apply(this.config.request_policy, request, body);
  }
  async start(request: ModelRequest, signal?: AbortSignal): Promise<ChatHttpStream> {
    checkModelSignal(signal);
    if (request.model.providerId !== this.config.provider_id) {
      throw new ModelError('InvalidRequest');
    }
    const value = this.encode(request);
    apply(this.config.request_policy, request, value);
    let body;
    try {
      body = encodeCanonicalJsonValue(value);
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (BigInt(body.length) > MAX_REQUEST_BYTES)
      throw new ModelError('BudgetExceeded');
    const exchange = new HttpExchange(this.config.timeout);
    const owner = new AbortController();
    const bound = signal === undefined ? owner.signal : AbortSignal.any([signal, owner.signal]);
    let retained = false;
    try {
      let response: Response;
      try {
        const operation = exchange.send(new Request(this.endpoint, {
          method: 'POST',
          headers: {
            authorization: this.#authorization,
            accept: 'text/event-stream',
            'content-type': 'application/json',
            'X-Client-Request-Id': request.requestId,
          },
          body,
        }), request => {
          const init: RequestInit & {
            dispatcher: Agent;
          } = { redirect: 'manual', dispatcher: this.client };
          return fetch(request, init);
        });
        try {
          response = await operation.run(bound);
        } finally {
          await operation[Symbol.asyncDispose]();
        }
      } catch (error) {
        if (signal?.aborted)
          throw new ModelError('Canceled');
        throw exchange.timedOut ? new ModelError('TimedOut') : transportError.request(error);
      }
      if (!response.ok)
        throw statusError(response.status);
      const contentType = rustTrim((response.headers.get('content-type') ?? '').split(';')[0] ?? '');
      if (contentType.toLowerCase() !== 'text/event-stream') {
        throw new ModelError('InvalidStream');
      }
      const length = response.headers.get('content-length');
      if (length !== null && /^\d+$/u.test(length) && BigInt(length) > MAX_RESPONSE_BYTES) {
        throw new ModelError('BudgetExceeded');
      }
      const stream = new ChatHttpStream(response, exchange, owner, new SseDecoder(MAX_EVENT_BYTES), new ChatDecoder(this.config.provider_id, MAX_TOOL_CALLS, MAX_EVENT_BYTES));
      retained = true;
      return stream;
    } finally {
      if (!retained) {
        owner.abort();
        await exchange[Symbol.asyncDispose]();
      }
    }
  }
  async [Symbol.asyncDispose]() {
    await this.client.close();
  }
}

export function statusError(status: number): ModelError {
  return status === 401 || status === 403 ? new ModelError('HttpAuthentication', status) : status === 429 ? new ModelError('HttpRateLimited', status) : new ModelError('UnexpectedStatus', status);
}

export class ChatHttpStream implements ModelStream, AsyncDisposable {
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  response: Response | null;
  readonly events: ModelStreamEvent[] = [];
  received = 0n;
  failed = false;
  #closing: Promise<void> | null = null;
  constructor(response: Response, readonly exchange: HttpExchange, readonly owner: AbortController, readonly sse: SseDecoder, readonly decoder: ChatDecoder) {
    this.response = response;
    this.reader = response.body?.getReader() ?? null;
  }
  async readNext(): Promise<ModelStreamEvent | null> {
    if (this.failed)
      throw new ModelError('InvalidStream');
    for (;;) {
      const event = this.events.shift();
      if (event !== undefined)
        return event;
      if (this.response === null)
        return null;
      let bytes: Uint8Array;
      try {
        if (this.reader === null)
          throw new ModelError('IncompleteStream');
        const chunk = await this.reader.read();
        if (chunk.done)
          throw new ModelError('IncompleteStream');
        bytes = chunk.value;
      } catch (error) {
        if (error instanceof ModelError)
          throw error;
        throw this.exchange.timedOut ? new ModelError('TimedOut') : transportError.response(error);
      }
      this.received += BigInt(bytes.length);
      if (this.received > MAX_RESPONSE_BYTES || this.received > (1n << 64n) - 1n) {
        throw new ModelError('BudgetExceeded');
      }
      for (const data of this.sse.feed(bytes)) {
        const events = this.decoder.decode(data);
        const complete = events.some(event => event.kind === 'completed');
        this.events.push(...events);
        if (complete) {
          this.response = null;
          await this.closeHttp();
          break;
        }
      }
    }
  }
  async next(signal?: AbortSignal): Promise<ModelStreamEvent | null> {
    const cancel = () => this.owner.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (signal?.aborted) {
        cancel();
        throw new ModelError('Canceled');
      }
      const result = await this.readNext();
      if (signal?.aborted)
        throw new ModelError('Canceled');
      return result;
    } catch (error) {
      this.failed = true;
      this.events.splice(0);
      this.response = null;
      await this.closeHttp();
      if (signal?.aborted)
        throw new ModelError('Canceled');
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
  closeHttp(): Promise<void> {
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
  async [Symbol.asyncDispose]() {
    this.response = null;
    this.events.splice(0);
    await this.closeHttp();
  }
}
