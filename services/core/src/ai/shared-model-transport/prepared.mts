// Shared prepared-model transport helpers.
import { randomUUID } from 'node:crypto';
import { ModelError, type ModelMessage, type ContentPart, type ModelRequest } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import type { PreparedAgentModel } from '../../agent/model.mts';
import { ResponsesContinuation } from '../../agent/model/responses-continuation.mts';
import { RejectingToolExecutor } from '../../agent/composed-tools.mts';
import { AgentCancellation } from '../../agent/cancellation.mts';
import type { TaskCompletion } from '../../agent/tasks.mts';
import type { CancellationSignal } from '../provider/cancellation.mts';
import type { ProviderInput, VisionGenerationResponse } from '../generation-contracts.mts';
import { AiError } from '../error.mts';
import { MAX_MODEL_INPUT_BYTES, consumeVisionStream, type VisionRunOptions } from '../shared-model-transport.mts';

export function legacySubmissionText(input: ProviderInput): string {
  return Array.from([input.systemText ?? '', ...input.messages.map(value => value.text)].filter(value => value.length > 0).join('\n\n')).slice(0, 1048576).join('');
}

export function mapAiError(error: AiError): RunError {
  const kind = error.kind;
  let original: ModelError | null = null;
  if (kind === 'Model') {
    const detail = error.detail;
    if (typeof detail !== 'object' || detail === null || !('cause' in detail) || !(detail.cause instanceof ModelError)) {
      throw error;
    }
    original = detail.cause;
  }
  const model = original ?? new ModelError(kind === 'Canceled' ? 'Canceled' : kind === 'InvalidInput' || kind === 'NativeWorkflow' && error.code() === 'invalid_input' ? 'InvalidRequest' : kind.startsWith('Credential') ? 'Authentication' : kind === 'Provider' && error.code() === 'invalid_response' ? 'InvalidStream' : 'Unavailable');
  return new RunError('Model', model);
}

export function resolveSubmissionCompletion(completion: TaskCompletion, result: {
  ok: true;
  value: VisionGenerationResponse;
} | {
  ok: false;
  error: AiError;
} | null): VisionGenerationResponse {
  if (completion === 'Canceled')
    throw new AiError('Canceled');
  if (completion === 'Completed') {
    if (result?.ok)
      return result.value;
    if (result && !result.ok)
      throw result.error;
    throw new AiError('TemporaryUnavailable');
  }
  if (result && !result.ok)
    throw result.error;
  throw new AiError('TemporaryUnavailable');
}

export function callPreparedText(prepared: PreparedAgentModel, input: ProviderInput, jsonResponse: boolean, maxOutputTokens: number, cancellation: CancellationSignal | null) {
  return callPreparedModel(prepared, input, jsonResponse, maxOutputTokens, false, {
    streamSink: null,
    cancellation,
    durable: null,
    turnId: null,
    agentCancellation: null,
    toolExecutor: null,
    toolDefinitions: [],
  });
}

export async function callPreparedModel(prepared: PreparedAgentModel, input: ProviderInput, jsonResponse: boolean, maxOutputTokens: number, vision: boolean, options: VisionRunOptions): Promise<VisionGenerationResponse> {
  const model = prepared.identity();
  const reasoningEffort = prepared.reasoningEffort();
  const capabilities = {
    vision,
    tools: options.toolExecutor !== null,
    parallelTools: false,
    reasoningEfforts: reasoningEffort === null ? [] : [reasoningEffort],
  };
  const messages = providerMessages(input, jsonResponse);
  if (messages.length === 0)
    throw new AiError('InvalidInput', '视觉请求没有可发送的内容');
  const requestId = randomUUID();
  const request: ModelRequest = {
    capturedHistory: null,
    requestId,
    model,
    messages,
    tools: options.toolDefinitions,
    maxOutputTokens,
    parallelToolCalls: false,
    reasoningEffort,
  };
  let transport;
  let transportName: string;
  if (prepared.usesResponsesProtocol()) {
    let continuation;
    try {
      continuation = new ResponsesContinuation(requestId, model, BigInt(MAX_MODEL_INPUT_BYTES));
    } catch (cause) {
      throw mapModelError(cause as ModelError);
    }
    try {
      transport = prepared.intoResponsesTransport(capabilities, continuation);
    } catch (cause) {
      throw new AiError('Provider', (cause as {
        kind: string;
      }).kind === 'Credentials' ? 'authentication' : 'invalid_request');
    }
    transportName = 'prepared-agent-responses';
  } else {
    try {
      transport = prepared.intoChatTransportWithPolicy(capabilities, 'MaxTokens', jsonResponse ? 'JsonObject' : 'ProviderDefault');
    } catch {
      throw new AiError('Provider', 'invalid_request');
    }
    transportName = 'prepared-agent-chat';
  }
  return consumeVisionStream(transport, request, options.streamSink, options.agentCancellation ?? (options.cancellation ? AgentCancellation.fromSignal(options.cancellation) : null), transportName, options.durable, options.turnId, options.toolExecutor ?? new RejectingToolExecutor());
}

export function providerMessages(input: ProviderInput, jsonResponse: boolean): ModelMessage[] {
  const messages: ModelMessage[] = [];
  if (input.systemText !== null) {
    messages.push({
      kind: 'system',
      text: input.systemText + (jsonResponse ? '\nReturn one valid JSON object and no surrounding prose.' : ''),
    });
  }
  for (const message of input.messages) {
    const content: ContentPart[] = [{ kind: 'text', text: message.text }];
    for (const image of message.images) {
      if (message.role !== 'user')
        throw new AiError('Provider', 'invalid_request');
      content.push({ kind: 'text', text: image.contextText }, decodeImage(image.dataUrl), { kind: 'text', text: `[${image.contextItemId}]` });
    }
    messages.push(message.role === 'user' ? {
      kind: 'user',
      content,
      sourceItemId: null,
    } : {
      kind: 'assistant',
      content,
      phase: null,
      toolCalls: [],
    });
  }
  return messages;
}

export function decodeImage(dataUrl: string): ContentPart {
  const comma = dataUrl.indexOf(',');
  const metadata = dataUrl.slice(0, comma);
  const encoded = dataUrl.slice(comma + 1);
  if (comma < 0 || metadata !== 'data:image/png;base64' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
    throw new AiError('Provider', 'invalid_request');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_MODEL_INPUT_BYTES) {
    throw new AiError('Provider', 'invalid_request');
  }
  return {
    kind: 'image',
    mediaType: 'image/png',
    bytes,
  };
}

export function mapModelError(error: ModelError): AiError {
  const code = error.code;
  if (code === 'Canceled')
    return new AiError('Canceled');
  let mapped: string;
  if (['Persistence', 'PersistenceDiagnostic'].includes(code)) {
    mapped = 'storage_error';
  } else if (['Authentication', 'HttpAuthentication'].includes(code)) {
    mapped = 'authentication';
  } else if (['RateLimited', 'HttpRateLimited'].includes(code)) {
    mapped = 'rate_limited';
  } else if (code === 'ContextWindowExceeded') {
    mapped = 'context_window_exceeded';
  } else if (code === 'UsageLimitReached') {
    mapped = 'usage_limit_reached';
  } else if (code === 'Truncated') {
    mapped = 'truncated_output';
  } else if (code === 'Filtered') {
    mapped = 'content_filtered';
  } else if (['UnsupportedCapability', 'InvalidRequest', 'ProviderRejected'].includes(code)) {
    mapped = 'invalid_request';
  } else if ([
    "Unavailable",
    "TimedOut",
    "ConnectionFailed",
    "ResponseReadFailed",
    "ServerOverloaded",
    "InternalServerError",
  ].includes(code) || code === 'UnexpectedStatus' && (error.status ?? 0) >= 500 && (error.status ?? 0) <= 599) {
    mapped = 'temporary_unavailable';
  } else if (code === 'UnexpectedStatus') {
    mapped = 'unexpected_status';
  } else {
    mapped = 'invalid_response';
  }
  return new AiError('Model', { code: mapped, cause: error });
}
