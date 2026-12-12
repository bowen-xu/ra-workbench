// Original agent-core/src/runner.rs main-turn loop, c54f796; Codex e363b08c, Apache-2.0.
// Copyright 2025 OpenAI. One terminal boundary owns sampling, tools and finalization.
import type { ModelMessage, ModelRequest, ModelTransport } from '../model/types.mts';
import { validateModelRequest, checkModelSignal } from '../model/types.mts';
import { boundToolResults, projectToolResults } from '../model/tool-output.mts';
import type { ReasoningSummaryIndex, TurnOutcome } from '../protocol/index.mts';
import { NoAdditionalInput, NoRetryWait, type ToolExecutor, type TurnEventSink, type RunIdSource, type RunLimits, type TurnRunResult, type TurnInputSource, type RetryWait } from './contracts.mts';
import type { SamplingContext } from './sampling-context.mts';
import { prepareSamplingContext } from './sampling-context.mts';
import { RunError } from './error.mts';
import type { RunRequest, RunState } from './state.mts';
import { checkedUsizeAdd } from './state.mts';
import { sample, SampleError } from './sample.mts';
import { retryModelFailure } from './retry.mts';
import { asRunError, finalize } from './tools.mts';
import { emitText, emitReasoningSummaryDelta } from './text.mts';

export interface TurnRunnerPorts {
  readonly transport: ModelTransport;
  readonly tools: ToolExecutor;
  readonly sink: TurnEventSink;
  readonly ids: RunIdSource;
  readonly limits: RunLimits;
}

function ownedRequest(request: ModelRequest): RunRequest {
  const owned = structuredClone(request);
  return { ...owned, messages: [...owned.messages] };
}

export class TurnRunner implements TurnRunnerPorts {
  readonly transport: ModelTransport;
  readonly tools: ToolExecutor;
  readonly sink: TurnEventSink;
  readonly ids: RunIdSource;
  readonly limits: RunLimits;
  constructor(ports: TurnRunnerPorts) {
    this.transport = ports.transport;
    this.tools = ports.tools;
    this.sink = ports.sink;
    this.ids = ports.ids;
    this.limits = ports.limits;
  }
  run(turnId: string, request: ModelRequest, signal?: AbortSignal): Promise<TurnRunResult> {
    return this.runWithInput(turnId, request, new NoAdditionalInput(), signal);
  }
  runWithInput(turnId: string, request: ModelRequest, input: TurnInputSource, signal?: AbortSignal): Promise<TurnRunResult> {
    return this.runWithRetryWait(turnId, request, input, new NoRetryWait(), signal);
  }
  runWithRetryWait(turnId: string, request: ModelRequest, input: TurnInputSource, retryWait: RetryWait, signal?: AbortSignal): Promise<TurnRunResult> {
    return this.runWithSamplingContext(turnId, request, input, retryWait, null, signal);
  }
  async runWithSamplingContext(turnId: string, request: ModelRequest, input: TurnInputSource, retryWait: RetryWait, context: SamplingContext | null, signal?: AbortSignal): Promise<TurnRunResult> {
    let result: TurnRunResult | null = null;
    let failure: RunError | null = null;
    let outcome: TurnOutcome;
    try {
      result = await this.runInner(turnId, ownedRequest(request), input, retryWait, context, signal);
      outcome = 'completed';
    } catch (cause) {
      failure = asRunError(cause);
      if (failure.isEventSink())
        throw failure;
      outcome = failure.code === 'Model' && failure.modelError?.code === 'Canceled' ? 'canceled' : 'failed';
    }
    if (failure !== null && outcome === 'failed') {
      await this.sink.emit({
        type: 'turnFailed',
        turnId,
        error: failure.message,
        category: failure.failureCategory(),
      });
    }
    await this.sink.emit({
      type: 'turnFinished',
      turnId,
      outcome,
    });
    if (failure !== null)
      throw failure;
    if (result === null)
      throw new Error('successful run result');
    return result;
  }
  private async runInner(turnId: string, initial: RunRequest, input: TurnInputSource, retryWait: RetryWait, context: SamplingContext | null, signal?: AbortSignal): Promise<TurnRunResult> {
    if (this.limits.model_calls === 0n || this.limits.output_bytes === 0n || this.limits.tool_output_bytes === 0n) {
      throw new RunError('Budget');
    }
    const policy = this.transport.toolOutputHistoryPrepared() ? null : this.transport.toolOutputPolicy();
    let request = initial;
    if (!projectToolResults(request.messages, policy, this.limits.tool_output_bytes)) {
      throw new RunError('Budget');
    }
    const responses = [];
    const state: RunState = {
      usedCalls: new Set(),
      toolCount: 0n,
      outputBytes: 0n,
      failedAttempts: 0,
      usage: { input: 0n, output: 0n },
    };
    let prepareSampling = false;
    let modelNeedsFollowUp = false;
    let canDrainPendingInput = false;
    let modelCalls = 0n;
    let inputSealed = false;
    let stopHookActive = false;
    for (;;) {
      checkModelSignal(signal);
      if (this.limits.model_calls !== null && modelCalls >= this.limits.model_calls) {
        throw new RunError('Budget');
      }
      modelCalls = checkedUsizeAdd(modelCalls, 1n);
      // The first response boundary owns the already admitted fresh input.
      if (prepareSampling) {
        const prepared = await prepareSamplingContext(context, turnId, request, modelNeedsFollowUp);
        canDrainPendingInput = !prepared.compacted || !modelNeedsFollowUp;
        request = ownedRequest(prepared.request);
        if (!boundToolResults(request.messages, this.limits.tool_output_bytes)) {
          throw new RunError('Budget');
        }
        prepareSampling = false;
      }
      if (!inputSealed && canDrainPendingInput && state.failedAttempts === 0) {
        appendInput(request, await input.drain(turnId, false));
      }
      try {
        validateModelRequest(request, this.transport.capabilities());
      } catch (cause) {
        throw asRunError(cause);
      }
      await this.sink.emit({
        type: 'phaseChanged',
        turnId,
        phase: 'runningModel',
      });
      if (modelCalls > 1n)
        request.requestId = this.ids.nextId();
      await this.sink.emit({
        type: 'modelRequestStarted',
        turnId,
        attemptId: request.requestId,
        model: request.model,
      });
      await this.sink.emit({
        type: 'modelOutputInterleavingStarted',
        turnId,
        attemptId: request.requestId,
      });
      const canFollowUp = this.limits.model_calls === null || modelCalls < this.limits.model_calls;
      const sampleHistoryStart = request.messages.length;
      let response;
      try {
        response = await sample(this, turnId, request, state, canFollowUp, context, signal);
      } catch (cause) {
        if (!(cause instanceof SampleError))
          throw cause;
        if (cause.model_failed && cause.error.code === 'Model' && cause.error.modelError !== undefined) {
          await retryModelFailure(this, turnId, request.requestId, cause.error.modelError, state, retryWait, canFollowUp, signal);
          if (request.messages.slice(sampleHistoryStart).some(message => message.kind === 'toolResult')) {
            prepareSampling = true;
            modelNeedsFollowUp = true;
          }
          continue;
        }
        throw cause.error;
      }
      state.failedAttempts = 0;
      modelNeedsFollowUp = response.toolCalls.length !== 0 || response.endTurn === false;
      responses.push(response);
      prepareSampling = true;
      if (modelNeedsFollowUp)
        continue;
      const hooks = context?.stopHooks() ?? null;
      if (hooks !== null) {
        if (!inputSealed && await input.hasPending(turnId))
          continue;
        const outcome = await hooks.run(turnId, request, response, stopHookActive);
        if (outcome.kind === 'stop') {
          if (!inputSealed)
            await input.sealForStop(turnId);
          for (;;) {
            const call = await this.tools.finalizationCall();
            if (call === null)
              break;
            const before = request.messages.length;
            await finalize(this, turnId, call, request, state, true, context);
            if (request.messages.slice(before).some(message => message.kind === 'toolResult' && message.isError)) {
              throw new RunError('HostFinalizationFailed');
            }
          }
          return { responses, messages: request.messages };
        }
        if (outcome.kind === 'followUp') {
          appendInput(request, [outcome.message]);
          stopHookActive = true;
          continue;
        }
      }
      if (!inputSealed) {
        if (await input.hasPendingOrSeal(turnId))
          continue;
        inputSealed = true;
      }
      const call = await this.tools.finalizationCall();
      if (call !== null) {
        await finalize(this, turnId, call, request, state, canFollowUp, context);
        modelNeedsFollowUp = true;
        continue;
      }
      if (context !== null)
        await context.observeNaturalEnd(turnId, request);
      return { responses, messages: request.messages };
    }
  }
  emitText(turnId: string, itemId: string, text: string): Promise<void> {
    return emitText(this, turnId, itemId, text);
  }
  emitReasoningSummaryDelta(turnId: string, itemId: string, index: ReasoningSummaryIndex, text: string): Promise<void> {
    return emitReasoningSummaryDelta(this, turnId, itemId, index, text);
  }
}

function appendInput(request: RunRequest, messages: readonly ModelMessage[]): void {
  if (messages.some(message => message.kind !== 'user')) {
    throw new RunError('EventSink');
  }
  request.messages.push(...structuredClone(messages));
}
