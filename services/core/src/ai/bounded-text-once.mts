// Original core/ai/bounded_text_once.rs, Workbench c54f796.
import { randomUUID } from 'node:crypto';
import { ResponseAssembler, validateModelRequest, type ModelRequest, type ModelTransport, type ModelResponse, ModelError } from '@research-assistant/agent-core/model';
import type { PreparedAgentModel } from '../agent/model.mts';
import { ResponsesContinuation } from '../agent/model/responses-continuation.mts';
import type { ProviderInput } from './generation-contracts.mts';
import { CancellationSignal } from './provider/cancellation.mts';
import { mapModelError, providerMessages } from './shared-model-transport.mts';
import { OwnedCall } from './owned-call.mts';
import { AiError } from './error.mts';

export async function callOnce(prepared: PreparedAgentModel, input: ProviderInput, signal: CancellationSignal): Promise<ModelResponse> {
  const model = prepared.identity();
  const effort = prepared.reasoningEffort();
  const capabilities = {
    vision: false,
    tools: false,
    parallelTools: false,
    reasoningEfforts: effort === null ? [] : [effort],
  };
  const requestId = randomUUID();
  const request: ModelRequest = {
    capturedHistory: null,
    requestId,
    model,
    messages: providerMessages(input, true),
    tools: [],
    maxOutputTokens: 700,
    parallelToolCalls: false,
    reasoningEffort: effort,
  };
  try {
    validateModelRequest(request, capabilities);
  } catch (cause) {
    throw mapModelError(cause as ModelError);
  }
  let transport: ModelTransport;
  if (prepared.usesResponsesProtocol()) {
    let receipts;
    try {
      receipts = new ResponsesContinuation(requestId, model, 32n * 1024n);
    } catch (cause) {
      throw mapModelError(cause as ModelError);
    }
    try {
      transport = prepared.intoResponsesTransport(capabilities, receipts);
    } catch {
      throw new AiError('Provider', 'invalid_request');
    }
  } else {
    try {
      transport = prepared.intoChatTransportWithPolicy(capabilities, 'MaxTokens', 'JsonObject');
    } catch {
      throw new AiError('Provider', 'invalid_request');
    }
  }
  try {
    const result = await signal.race(new OwnedCall(cancellation => consume(transport, request, cancellation)));
    if (!result.ok)
      throw new AiError('Canceled');
    return result.value;
  } catch (cause) {
    if (signal.isCancelled())
      throw new AiError('Canceled');
    throw cause;
  }
}

export async function consume(transport: ModelTransport, request: ModelRequest, cancellation = new CancellationSignal()): Promise<ModelResponse> {
  try {
    await transport.authorizeRequest(request);
    const stream = await transport.start(request, cancellation.signal);
    try {
      const assembler = new ResponseAssembler({
        textBytes: 16n * 1024n,
        argumentBytes: 1n,
        toolCalls: 1n,
      }).withRequestedModel(request.model);
      for (;;) {
        const event = await stream.next(cancellation.signal);
        if (event === null)
          break;
        if (event.kind === 'toolCallStarted' || event.kind === 'outputItemDone' && event.item.normalized?.type === 'toolCall') {
          throw new ModelError('InvalidStream');
        }
        assembler.push(event);
      }
      return assembler.finish();
    } finally {
      await stream[Symbol.asyncDispose]();
    }
  } catch (cause) {
    throw mapModelError(cause as ModelError);
  }
}
