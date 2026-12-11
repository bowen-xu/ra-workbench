// Original core/ai/embedding.rs, Workbench c54f796. Configuration and secrets remain owned here.
import type { Connection } from '../storage/connection.mts';
import type { JsonCredentialStore } from './credential.mts';
import type { CancellationSignal } from './provider/cancellation.mts';
import { QwenEmbeddingProvider, type EmbeddingHttpWire } from './provider/qwen-embedding.mts';
import { ProviderError, type EmbeddingResponse } from './provider/model.mts';
import { resolveEmbeddingProviderConfiguration, type EmbeddingProviderConfiguration } from './index.mts';

export type { EmbeddingResponse } from './provider/model.mts';

export class EmbeddingCallError extends Error {
  constructor(readonly kind: 'Configuration' | 'Provider', readonly providerError: ProviderError | null = null) {
    super(kind);
    this.name = 'EmbeddingCallError';
  }
}

export class EmbeddingAccess {
  constructor(private readonly credentials: JsonCredentialStore, private readonly wire?: EmbeddingHttpWire) { }
  static forTest(credentials: JsonCredentialStore, wire: EmbeddingHttpWire): EmbeddingAccess {
    return new EmbeddingAccess(credentials, wire);
  }
  async prepareIn(connection: Connection): Promise<PreparedEmbedding> {
    let configuration: EmbeddingProviderConfiguration;
    try {
      configuration = await resolveEmbeddingProviderConfiguration(connection, this.credentials);
    } catch {
      throw new EmbeddingCallError('Configuration');
    }
    return new PreparedEmbedding(configuration, this.wire);
  }
}

export class PreparedEmbedding {
  #used = false;
  constructor(private readonly configuration: EmbeddingProviderConfiguration, private readonly wire?: EmbeddingHttpWire) { }
  providerId(): string {
    return 'qwen-embedding';
  }
  modelId(): string {
    return this.configuration.modelId;
  }
  async embed(inputs: readonly string[], dimension: bigint, cancellation: CancellationSignal): Promise<EmbeddingResponse> {
    if (this.#used || this.configuration.timeoutMs < 0n || this.configuration.timeoutMs > 18446744073709551615n) {
      throw new EmbeddingCallError('Configuration');
    }
    this.#used = true;
    try {
      const provider = new QwenEmbeddingProvider(this.configuration.baseUrl, this.configuration.credential);
      if (this.wire !== undefined)
        provider.withTestWire(this.wire);
      return await provider.embed({
        modelId: this.configuration.modelId,
        inputs,
        dimension,
        timeoutMs: this.configuration.timeoutMs,
      }, cancellation);
    } catch (cause) {
      if (cause instanceof ProviderError) {
        throw new EmbeddingCallError('Provider', cause);
      }
      throw cause;
    }
  }
}
