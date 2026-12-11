// Original core/ai/provider/deepseek.rs, Workbench c54f796; development-data provider.
import type { ProviderSecret } from '../credential.mts';
import type { GenerationProvider } from './index.mts';
import { CancellationSignal } from './cancellation.mts';
import { ProviderError, type GenerationRequest, type GenerationResponse, type ProviderErrorKind, type ProviderCapabilities } from './model.mts';
import { DeepSeekRequestSerde, DeepSeekResponseSerde, type DeepSeekRequest, type DeepSeekResponse } from './deepseek.wire.mts';
import { HttpExchange } from './http-owner.mts';

const MAX_RESPONSE_BYTES = 1024 * 1024;

export function fromGeneration(request: GenerationRequest): DeepSeekRequest {
  return {
    model: request.modelId,
    messages: request.messages.map(message => ({ role: message.role, content: message.content })),
    thinking: { type: request.thinkingMode },
    max_tokens: request.maxOutputTokens,
    response_format: { type: 'json_object' },
    stream: false,
  };
}

export function intoGeneration(payload: DeepSeekResponse): GenerationResponse {
  const choice = payload.choices[0];
  if (payload.choices.length !== 1 || choice === undefined) {
    throw new ProviderError('InvalidResponse');
  }
  const failures: Readonly<Record<string, ProviderErrorKind>> = {
    length: 'TruncatedOutput',
    content_filter: 'ContentFiltered',
    tool_calls: 'ForbiddenToolCall',
    insufficient_system_resource: 'TemporaryUnavailable',
  };
  if (choice.finish_reason !== 'stop') {
    throw new ProviderError(failures[choice.finish_reason] ?? 'InvalidResponse');
  }
  if (choice.message.tool_calls !== null && choice.message.tool_calls.length > 0) {
    throw new ProviderError('ForbiddenToolCall');
  }
  const content = choice.message.content ?? '';
  if (content.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === '') {
    throw new ProviderError('InvalidResponse');
  }
  return {
    modelId: payload.model,
    content,
    usage: {
      inputTokens: payload.usage?.prompt_tokens ?? null,
      outputTokens: payload.usage?.completion_tokens ?? null,
      cacheHitTokens: payload.usage?.prompt_cache_hit_tokens ?? null,
      cacheMissTokens: payload.usage?.prompt_cache_miss_tokens ?? null,
    },
  };
}

export function mapHttpError(status: number, retryAfter: string | null): ProviderError {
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

export class DeepSeekGenerationProvider implements GenerationProvider {
  private readonly endpoint: string;
  constructor(baseUrl: string, private readonly credential: ProviderSecret) {
    const base = baseUrl.replace(/\/+$/u, '');
    if (base !== 'https://api.deepseek.com' && base !== 'https://api.deepseek.com/v1') {
      throw new ProviderError('InvalidRequest');
    }
    this.endpoint = base + '/chat/completions';
  }
  capabilities(): ProviderCapabilities {
    return {
      providerId: 'deepseek',
      providerKind: 'generation',
      isCloud: true,
      supportsStructuredOutput: true,
      supportsStreaming: true,
      supportsCancellation: true,
      supportsUsage: true,
      supportsVisionInput: false,
    };
  }
  async generate(request: GenerationRequest, cancellation: CancellationSignal): Promise<GenerationResponse> {
    if (cancellation.isCancelled())
      throw new ProviderError('Canceled');
    const exchange = new HttpExchange(request.timeoutMs);
    try {
      const requestBody = DeepSeekRequestSerde.encode(fromGeneration(request));
      const responseResult = await cancellation.race(exchange.send(new Request(this.endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          authorization: `Bearer ${this.credential.expose()}`,
          'content-type': 'application/json',
        },
        body: Uint8Array.from(requestBody),
      })));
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
      let payload: DeepSeekResponse;
      try {
        payload = DeepSeekResponseSerde.decode(bytes.value);
      } catch {
        throw new ProviderError('InvalidResponse');
      }
      return intoGeneration(payload);
    } catch (cause) {
      if (cause instanceof ProviderError)
        throw cause;
      throw new ProviderError(exchange.timedOut ? 'Timeout' : 'TemporaryUnavailable');
    } finally {
      await exchange[Symbol.asyncDispose]();
    }
  }
}
