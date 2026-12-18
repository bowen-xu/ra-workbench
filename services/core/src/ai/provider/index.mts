// Original core/ai/provider/mod.rs, Workbench c54f796.
import {FixtureGenerationProvider} from './fixture.mts';
import type {GenerationRequest, GenerationResponse, EmbeddingRequest, EmbeddingResponse, ProviderCapabilities} from './model.mts';
import type {CancellationSignal} from './cancellation.mts';
export * from './model.mts';
export {CancellationSignal} from './cancellation.mts';
export {FixtureGenerationProvider} from './fixture.mts';
export type {FixtureBehavior} from './fixture.mts';
export {DeepSeekGenerationProvider} from './deepseek.mts';
export {QwenEmbeddingProvider} from './qwen-embedding.mts';
export type {EmbeddingHttpWire} from './qwen-embedding.mts';
export {SharedResponsesGenerationProvider} from '../shared-responses.mts';
export interface GenerationProvider {capabilities(): ProviderCapabilities; generate(request: GenerationRequest, cancellation: CancellationSignal): Promise<GenerationResponse>}
export interface EmbeddingProvider {embed(request: EmbeddingRequest, cancellation: CancellationSignal): Promise<EmbeddingResponse>}
export function capabilitiesFor(providerId: string): ProviderCapabilities | null {
  if (providerId === 'fixture-generation') return FixtureGenerationProvider.default().capabilities();
  if (!['deepseek', 'openai', 'qwen', 'qwen-embedding', 'gemini'].includes(providerId)) return null;
  const embedding = providerId === 'qwen-embedding';
  return {providerId, providerKind: embedding ? 'embedding' : 'generation', isCloud: true, supportsStructuredOutput: !embedding, supportsStreaming: !embedding,
    supportsCancellation: true, supportsUsage: providerId !== 'openai', supportsVisionInput: providerId === 'openai' || providerId === 'qwen' || providerId === 'gemini'};
}
