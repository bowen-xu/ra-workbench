// Deterministic fixture provider for Core AI diagnostics and cancellation tests.
import { setTimeout as delay } from 'node:timers/promises';
import type { GenerationProvider } from './index.mts';
import { CancellationSignal } from './cancellation.mts';
import { ProviderError, type ProviderErrorKind, type GenerationRequest, type GenerationResponse, type ProviderCapabilities } from './model.mts';
import { DEFAULT_CONTENT } from './fixture-content.mts';

export type FixtureBehavior = {
  readonly kind: 'delayed';
  readonly content: string;
  readonly delayMs: bigint;
} | {
  readonly kind: 'failure';
  readonly failure: ProviderErrorKind;
};

export class FixtureGenerationProvider implements GenerationProvider {
  private constructor(private readonly content = DEFAULT_CONTENT, private readonly delayMs: bigint | null = null, private readonly failure: ProviderErrorKind | null = null) { }
  static default(): FixtureGenerationProvider {
    return new FixtureGenerationProvider();
  }
  static withBehavior(behavior: FixtureBehavior): FixtureGenerationProvider {
    return behavior.kind === 'delayed' ? new FixtureGenerationProvider(behavior.content, behavior.delayMs) : new FixtureGenerationProvider('', null, behavior.failure);
  }
  capabilities(): ProviderCapabilities {
    return {
      providerId: 'fixture-generation',
      providerKind: 'generation',
      isCloud: false,
      supportsStructuredOutput: true,
      supportsStreaming: false,
      supportsCancellation: true,
      supportsUsage: true,
      supportsVisionInput: false,
    };
  }
  async generate(request: GenerationRequest, cancellation: CancellationSignal): Promise<GenerationResponse> {
    if (cancellation.isCancelled())
      throw new ProviderError('Canceled');
    if (this.failure !== null)
      throw new ProviderError(this.failure);
    if (this.delayMs !== null) {
      const controller = new AbortController();
      let pending: Promise<void> | undefined;
      const result = await cancellation.race({
        run: signal => pending = delay(Number(this.delayMs), undefined, { signal: AbortSignal.any([signal, controller.signal]) }),
        [Symbol.asyncDispose]: async () => {
          controller.abort();
          if (pending !== undefined)
            await Promise.allSettled([pending]);
        },
      });
      if (!result.ok)
        throw new ProviderError('Canceled');
    }
    return {
      modelId: request.modelId,
      content: this.content,
      usage: {
        inputTokens: 12n,
        outputTokens: 8n,
        cacheHitTokens: 0n,
        cacheMissTokens: 12n,
      },
    };
  }
}
