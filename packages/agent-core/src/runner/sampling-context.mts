// Original sampling_context.rs authority-preserving callback boundary, c54f796; Codex e363b08c, Apache-2.0.
import type { ModelMessage, ModelRequest, ModelResponse } from '../model/types.mts';
import { ModelError } from '../model/types.mts';
import { RunError } from './error.mts';
import { ownedValueEqual } from '../primitives.mts';

export interface PreparedSamplingContext {
  readonly request: ModelRequest;
  readonly compacted: boolean;
}
export type StopHookOutcome = {
  readonly kind: 'continue' | 'stop';
} | {
  readonly kind: 'followUp';
  readonly message: ModelMessage;
};

export interface StopHooks {
  run(turnId: string, request: ModelRequest, response: ModelResponse, stopHookActive: boolean): Promise<StopHookOutcome>;
}
export abstract class SamplingContext {
  stopHooks(): StopHooks | null {
    return null;
  }
  async observeItem(_turnId: string, _request: ModelRequest): Promise<void> { }
  async observeNaturalEnd(_turnId: string, _request: ModelRequest): Promise<void> { }
  async observeResponse(_turnId: string, _request: ModelRequest, _response: ModelResponse): Promise<void> { }
  async observeToolResult(_turnId: string, _request: ModelRequest): Promise<void> { }
  abstract prepare(turnId: string, request: ModelRequest, modelNeedsFollowUp: boolean): Promise<PreparedSamplingContext>;
}

export async function prepareSamplingContext(context: SamplingContext | null, turnId: string, request: ModelRequest, modelNeedsFollowUp: boolean): Promise<PreparedSamplingContext> {
  if (context === null)
    return { request, compacted: false };
  const binding = structuredClone(request.model);
  const tools = structuredClone(request.tools);
  const outputLimit = request.maxOutputTokens;
  const parallel = request.parallelToolCalls;
  const effort = request.reasoningEffort;
  const prepared = await context.prepare(turnId, request, modelNeedsFollowUp);
  if (!ownedValueEqual(prepared.request.model, binding) || !ownedValueEqual(prepared.request.tools, tools)
    || prepared.request.maxOutputTokens !== outputLimit || prepared.request.parallelToolCalls !== parallel
    || prepared.request.reasoningEffort !== effort) {
    throw RunError.fromModel(new ModelError('InvalidRequest'));
  }
  return prepared;
}
