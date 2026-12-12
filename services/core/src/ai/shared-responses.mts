// Original core/ai/shared_responses.rs, Workbench c54f796.
import type { AgentModelResolver } from '../agent/model.mts';
import type { GenerationProvider, GenerationRequest, GenerationResponse } from './provider/index.mts';
import { ProviderError } from './provider/model.mts';
import type { CancellationSignal } from './provider/cancellation.mts';
import { AiError } from './error.mts';
import { ModelError } from '@research-assistant/agent-core/model';
import { callPreparedText, callPreparedTextSubmission, callPreparedVision, callPreparedVisionSubmission } from './shared-model-transport.mts';

export { callPreparedText, callPreparedTextSubmission, callPreparedVision, callPreparedVisionSubmission };
import type { ProviderInput } from './generation-contracts.mts';
import { withTimeout } from './owned-call.mts';

const BOUNDED_INSTRUCTIONS = 'You are a bounded research-text generation engine. Return only the JSON requested by the messages below. Do not invoke any tool.';

export class SharedResponsesGenerationProvider implements GenerationProvider {
  constructor(private readonly models: AgentModelResolver, private readonly reasoningEffort: string | null) { }
  capabilities() {
    return {
      providerId: 'openai',
      providerKind: 'generation',
      isCloud: true,
      supportsStructuredOutput: true,
      supportsStreaming: true,
      supportsCancellation: true,
      supportsUsage: true,
      supportsVisionInput: false,
    };
  }
  async generate(request: GenerationRequest, signal: CancellationSignal): Promise<GenerationResponse> {
    let prepared;
    try {
      prepared = await this.models.prepare('Review', {
        providerId: 'openai',
        modelId: request.modelId,
        reasoningEffort: this.reasoningEffort,
        serviceTier: null,
      });
    } catch {
      throw new ProviderError('InvalidRequest');
    }
    let response;
    try {
      response = await withTimeout(request.timeoutMs, cancellation => callPreparedText(prepared, providerInput(request), true, request.maxOutputTokens, cancellation), () => new ProviderError('Timeout'), signal);
    } catch (cause) {
      if (cause instanceof ProviderError)
        throw cause;
      throw providerError(cause);
    }
    return {
      modelId: request.modelId,
      content: response.content,
      usage: {
        inputTokens: response.inputTokens !== null && response.inputTokens >= 0n ? response.inputTokens : null,
        outputTokens: response.outputTokens !== null && response.outputTokens >= 0n ? response.outputTokens : null,
        cacheHitTokens: null,
        cacheMissTokens: null,
      },
    };
  }
}
export { SharedResponsesGenerationProvider as CodexCliGenerationProvider };

export function providerInput(request: GenerationRequest): ProviderInput {
  return providerMessagesInput(request.messages);
}

export function providerMessagesInput(sourceMessages: GenerationRequest['messages']): ProviderInput {
  let systemText = sourceMessages.length === 0 ? '' : BOUNDED_INSTRUCTIONS;
  const messages = [];
  for (const message of sourceMessages) {
    if (message.role === 'system') {
      systemText += '\n\n' + message.content;
    } else {
      messages.push({
        role: 'user' as const,
        text: message.content,
        images: [],
      });
    }
  }
  return {
    auditText: 'shared-agent-responses:text-generation',
    systemText: systemText === '' ? null : systemText,
    messages,
  };
}

export function providerError(error: unknown): ProviderError {
  if (!(error instanceof AiError))
    throw error;
  const code = error.code();
  const kind = ['authentication', 'credential_missing', 'credential_invalid'].includes(code) ? 'Authentication' : code === 'rate_limited' ? 'RateLimited' : ['invalid_input', 'invalid_request'].includes(code) ? 'InvalidRequest' : code === 'timeout' ? 'Timeout' : code === 'canceled' ? 'Canceled' : code === 'truncated_output' ? 'TruncatedOutput' : code === 'content_filtered' ? 'ContentFiltered' : code === 'forbidden_tool_call' ? 'ForbiddenToolCall' : code === 'invalid_response' ? 'InvalidResponse' : 'TemporaryUnavailable';
  const detail = error.detail;
  const cause = error.kind === 'Model' && typeof detail === 'object' && detail !== null && 'cause' in detail && detail.cause instanceof ModelError ? detail.cause : null;
  return new ProviderError(kind, null, cause);
}
