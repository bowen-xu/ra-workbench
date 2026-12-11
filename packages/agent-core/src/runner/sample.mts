// Original runner/sample.rs, c54f796: one stream plus all owned in-flight tools.
import type { CompletedModelItem, ModelRequest, ModelResponse, ModelStream, ModelStreamEvent } from '../model/types.mts';
import { ModelError, checkModelSignal } from '../model/types.mts';
import { ResponseAssembler } from '../model/stream.mts';
import type { TurnRunner } from './turn-runner.mts';
import { RunError } from './error.mts';
import type { SamplingContext } from './sampling-context.mts';
import type { RunRequest, RunState } from './state.mts';
import { checkedUsizeAdd, sumUsage } from './state.mts';
import { OutputItems, appendItem, appendLegacy } from './output.mts';
import { asRunError, prepareTool, validateTool, persistToolIntent, commitTool, finishTools } from './tools.mts';
import { ToolQueue, PendingModelRead } from './tools/queue.mts';

export class SampleError extends Error {
  constructor(readonly error: RunError, readonly model_failed: boolean) {
    super(error.message, { cause: error });
  }
}
/** Explicit lifetime required by Node in place of Rust's deterministic drop(stream).
 * Each real adapter and original fixture must close its actual pending I/O owner.
 */
export interface OwnedModelStream extends ModelStream, AsyncDisposable {
}

async function releaseStream(stream: ModelStream): Promise<void> {
  await stream[Symbol.asyncDispose]();
}

export async function sample(runner: TurnRunner, turnId: string, request: RunRequest, state: RunState, canFollowUp: boolean, context: SamplingContext | null, signal?: AbortSignal): Promise<ModelResponse> {
  checkModelSignal(signal);
  let assembler: ResponseAssembler;
  try {
    assembler = new ResponseAssembler(runner.limits.response).withRequestedModel(request.model);
  } catch (error) {
    throw sampleError(error);
  }
  let stream: ModelStream;
  try {
    stream = await runner.transport.start(structuredClone(request), signal);
  } catch (error) {
    throw new SampleError(asRunError(error), true);
  }
  const output = new OutputItems();
  const queue = new ToolQueue(runner.tools);
  const start = request.messages.length;
  let toolsPhase = false;
  let earlyResults = false;
  let failure: RunError | null = null;
  let response: ModelResponse | null = null;
  try {
    let next = new PendingModelRead(() => stream.next(signal));
    for (;;) {
      const step = await queue.next(next);
      if (step.kind === 'tool') {
        try {
          await commitTool(runner, turnId, step.completed, request, context);
        } catch (cause) {
          const error = asRunError(cause);
          if (error.isEventSink()) {
            queue.stopWaiting();
          } else {
            queue.abortWaiting();
          }
          throw error;
        } finally {
          queue.releaseResult();
        }
        earlyResults = true;
        continue;
      }
      const event = step.event;
      if (event === null)
        throw new ModelError('IncompleteStream');
      const completed = event.kind === 'completed';
      assembler.push(event);
      await observeIdentity(runner, turnId, request.requestId, event);
      const growth = output.textGrowth(event);
      if (growth > 0n) {
        state.failedAttempts = 0;
        state.outputBytes = checkedUsizeAdd(state.outputBytes, growth);
        if (runner.limits.output_bytes !== null && state.outputBytes > runner.limits.output_bytes) {
          throw new RunError('Budget');
        }
      }
      await output.observe(runner, turnId, event);
      const item = assembler.completedItem(event);
      if (item !== null) {
        if (item.normalized?.type === 'toolCall') {
          const prepared = prepareTool(runner, item.normalized, request, state, canFollowUp);
          const acceptedId = await output.accept(runner, turnId, request.requestId, item, prepared.call_id);
          appendStreamItem(request, item, acceptedId, start);
          if (context !== null)
            await context.observeItem(turnId, request);
          await validateTool(runner, prepared, request);
          if (!toolsPhase) {
            await runner.sink.emit({
              type: 'phaseChanged',
              turnId,
              phase: 'runningTools',
            });
            toolsPhase = true;
          }
          await persistToolIntent(runner, turnId, prepared);
          queue.admit(prepared);
        } else {
          const acceptedId = await output.accept(runner, turnId, request.requestId, item, null);
          appendStreamItem(request, item, acceptedId, start);
          if (context !== null)
            await context.observeItem(turnId, request);
        }
      }
      if (completed)
        break;
      next = new PendingModelRead(() => stream.next(signal));
    }
    response = assembler.finish();
    await output.completeLegacy(runner, turnId, response);
    appendLegacy(request, response, start);
    await runner.sink.emit({
      type: 'modelRequestFinished',
      turnId,
      attemptId: request.requestId,
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
    });
    state.usage.input = sumUsage(state.usage.input, response.usage.inputTokens);
    state.usage.output = sumUsage(state.usage.output, response.usage.outputTokens);
    await runner.sink.emit({
      type: 'usage',
      turnId,
      inputTokens: state.usage.input,
      outputTokens: state.usage.output,
    });
    if (context !== null) {
      if (earlyResults) {
        const responseRequest = structuredClone(request);
        responseRequest.messages.splice(start, responseRequest.messages.length - start, ...responseRequest.messages.slice(start).filter(message => message.kind !== 'toolResult'));
        await context.observeResponse(turnId, responseRequest, response);
        await context.observeItem(turnId, request);
      } else {
        await context.observeResponse(turnId, request, response);
      }
    }
  } catch (cause) {
    failure = signal?.aborted && cause instanceof DOMException && cause.name === 'AbortError' ? RunError.fromModel(new ModelError('Canceled')) : asRunError(cause);
  } finally {
    // Release the original HTTP owner before draining tools or entering backoff.
    // Disposal adapter failures still cannot detach admitted effect owners.
    try {
      await releaseStream(stream);
    } catch (cause) {
      queue.stopWaiting();
      await finishTools(runner, turnId, queue, request, context, false);
      throw cause;
    }
  }
  const recordResults = failure?.isEventSink() !== true;
  if (failure?.code === 'Model' && failure.modelError?.code === 'Canceled') {
    queue.abortWaiting();
  }
  try {
    await finishTools(runner, turnId, queue, request, context, recordResults);
  } catch (error) {
    throw new SampleError(asRunError(error), false);
  }
  if (failure !== null)
    throw sampleError(failure);
  if (response === null)
    throw new Error('completed sample response');
  return response;
}

async function observeIdentity(runner: TurnRunner, turnId: string, attemptId: string, event: ModelStreamEvent): Promise<void> {
  if (event.kind === 'started') {
    await runner.sink.emit({
      type: 'modelResponseStarted',
      turnId,
      attemptId,
      responseId: event.responseId,
      model: event.actualModel,
    });
  } else if (event.kind === 'startedWithoutModel') {
    await runner.sink.emit({
      type: 'modelResponseStarted',
      turnId,
      attemptId,
      responseId: event.responseId,
      model: null,
    });
  } else if (event.kind === 'modelIdentityObserved') {
    await runner.sink.emit({
      type: 'modelIdentityObserved',
      turnId,
      attemptId,
      model: event.model,
    });
  }
}

function appendStreamItem(request: RunRequest, item: CompletedModelItem, id: string, start: number): void {
  const offset = request.messages.slice(start).findIndex(message => message.kind === 'toolResult');
  appendItem(request, item, id);
  if (offset >= 0) {
    const appended = request.messages.pop();
    if (appended === undefined)
      throw new Error('just appended item');
    request.messages.splice(start + offset, 0, appended);
  }
}

function sampleError(cause: unknown): SampleError {
  const error = asRunError(cause);
  return new SampleError(error, error.code === 'Model');
}
