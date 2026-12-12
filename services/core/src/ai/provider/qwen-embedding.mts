// Original core/ai/provider/qwen_embedding.rs, Workbench c54f796.
import type { ProviderSecret } from '../credential.mts';
import type { EmbeddingProvider } from './index.mts';
import { CancellationSignal } from './cancellation.mts';
import { ProviderError, type EmbeddingRequest, type EmbeddingResponse, type ProviderErrorKind } from './model.mts';
import { QwenEmbeddingRequestSerde, QwenEmbeddingResponseSerde, type QwenEmbeddingResponse } from './qwen-embedding.wire.mts';
import { HttpExchange } from './http-owner.mts';

export interface EmbeddingHttpWire {
  respond(request: Request): Promise<Response>;
}
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export function embeddingEndpoint(baseUrl: string): URL {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''));
  } catch {
    throw new ProviderError('InvalidRequest');
  }
  if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.aliyuncs.com') || endpoint.username !== '' || endpoint.password !== '' || endpoint.search !== '' || endpoint.hash !== ''
    || endpoint.pathname.replace(/\/+$/u, '') !== '/compatible-mode/v1') {
    throw new ProviderError('InvalidRequest');
  }
  endpoint.pathname = '/compatible-mode/v1/embeddings';
  return endpoint;
}

function validateRequest(request: EmbeddingRequest): void {
  const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  if (trim(request.modelId) === '' || Buffer.byteLength(request.modelId) > 200 || request.inputs.length === 0 || request.inputs.length > 20 || request.inputs.some(input => trim(input) === '')
    || request.dimension === 0n || request.dimension > 4096n) {
    throw new ProviderError('InvalidRequest');
  }
}

export function normalize(payload: QwenEmbeddingResponse, count: number, dimension: bigint): EmbeddingResponse {
  if (payload.data.length !== count)
    throw new ProviderError('InvalidResponse');
  const vectors: (readonly number[] | undefined)[] = Array.from({ length: count });
  for (const item of payload.data) {
    const index = Number(item.index);
    if (item.index >= BigInt(count) || BigInt(item.embedding.length) !== dimension || item.embedding.some(value => !Number.isFinite(value)) || vectors[index] !== undefined) {
      throw new ProviderError('InvalidResponse');
    }
    vectors[index] = item.embedding.map(Math.fround);
  }
  const ordered: (readonly number[])[] = [];
  for (const vector of vectors) {
    if (vector === undefined)
      throw new ProviderError('InvalidResponse');
    ordered.push(vector);
  }
  return {
    modelId: payload.model,
    vectors: ordered,
    usage: {
      inputTokens: payload.usage?.prompt_tokens ?? payload.usage?.total_tokens ?? null,
      outputTokens: null,
      cacheHitTokens: null,
      cacheMissTokens: null,
    },
  };
}

function mapHttpError(status: number, retryAfter: string | null): ProviderError {
  const kind: ProviderErrorKind = status === 400 || status === 422 ? 'InvalidRequest' : status === 401 || status === 403 ? 'Authentication' : status === 402 ? 'InsufficientBalance'
    : status === 429 ? 'RateLimited' : status >= 500 && status <= 599 ? 'TemporaryUnavailable' : 'InvalidResponse';
  let retryAfterMs: bigint | null = null;
  if (retryAfter !== null && /^\+?\d+$/u.test(retryAfter)) {
    const seconds = BigInt(retryAfter);
    if (seconds <= 18446744073709551615n) {
      retryAfterMs = seconds > 300n ? 300000n : seconds * 1000n;
    }
  }
  return ProviderError.withRetryAfter(kind, retryAfterMs);
}

export class QwenEmbeddingProvider implements EmbeddingProvider {
  private readonly endpoint: URL;
  private wire: EmbeddingHttpWire | undefined;
  constructor(baseUrl: string, private readonly credential: ProviderSecret) {
    this.endpoint = embeddingEndpoint(baseUrl);
  }
  withTestWire(wire: EmbeddingHttpWire): this {
    this.wire = wire;
    return this;
  }
  async embed(request: EmbeddingRequest, cancellation: CancellationSignal): Promise<EmbeddingResponse> {
    validateRequest(request);
    if (cancellation.isCancelled())
      throw new ProviderError('Canceled');
    const exchange = new HttpExchange(request.timeoutMs);
    try {
      const body = QwenEmbeddingRequestSerde.encode({
        model: request.modelId,
        input: request.inputs,
        dimensions: request.dimension,
        encoding_format: 'float',
      });
      const pending = new Request(this.endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          authorization: `Bearer ${this.credential.expose()}`,
          'content-type': 'application/json',
        },
        body: Uint8Array.from(body),
      });
      const responseResult = await cancellation.race(exchange.send(pending, this.wire === undefined ? undefined : request => this.wire!.respond(request)));
      if (!responseResult.ok)
        throw new ProviderError('Canceled');
      const response = responseResult.value;
      if (!response.ok) {
        throw mapHttpError(response.status, response.headers.get('retry-after'));
      }
      const length = response.headers.get('content-length');
      if (length !== null && /^\d+$/u.test(length) && BigInt(length) > BigInt(MAX_RESPONSE_BYTES)) {
        throw new ProviderError('InvalidResponse');
      }
      const bytes = await cancellation.race(exchange.bytes(response));
      if (!bytes.ok)
        throw new ProviderError('Canceled');
      if (bytes.value.byteLength > MAX_RESPONSE_BYTES) {
        throw new ProviderError('InvalidResponse');
      }
      let payload: QwenEmbeddingResponse;
      try {
        payload = QwenEmbeddingResponseSerde.decode(bytes.value);
      } catch {
        throw new ProviderError('InvalidResponse');
      }
      return normalize(payload, request.inputs.length, request.dimension);
    } catch (cause) {
      if (cause instanceof ProviderError)
        throw cause;
      throw new ProviderError(exchange.timedOut ? 'Timeout' : 'TemporaryUnavailable');
    } finally {
      await exchange[Symbol.asyncDispose]();
    }
  }
}
