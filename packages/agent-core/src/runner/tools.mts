// Original runner/tools.rs, c54f796; Codex e363b08c parallel/turn adaptation, Apache-2.0.
// Copyright 2025 OpenAI. Acceptance precedes validation and every effect.
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ModelRequest, ToolCall, ToolCallIntent } from '../model/types.mts';
import { ModelError } from '../model/types.mts';
import { intentFromCall, parseToolCall } from '../model/tool-intent.mts';
import { MAX_NATIVE_ITEM_BYTES } from '../protocol/native-item.mts';
import { projectToolOutput } from '../model/tool-output.mts';
import { childSubmissionRequestId } from '../conversation/identity.mts';
import { utf8Length } from '../primitives.mts';
import type { ToolOutput } from './contracts.mts';
import type { TurnRunner } from './turn-runner.mts';
import type { SamplingContext } from './sampling-context.mts';
import type { RunRequest, RunState } from './state.mts';
import { checkedUsizeAdd } from './state.mts';
import { RunError } from './error.mts';
import { appendItem } from './output.mts';
import * as feedback from './tool-feedback.mts';
import { ToolQueue, type CompletedTool } from './tools/queue.mts';

export interface PreparedTool {
  readonly intent: ToolCallIntent;
  call: ToolCall | null;
  readonly call_id: string;
  feedback: ToolOutput | null;
  failure: RunError | null;
  readonly index: bigint;
  parallel: boolean;
}

export async function persistToolIntent(runner: TurnRunner, turnId: string, prepared: PreparedTool): Promise<void> {
  if (prepared.feedback !== null || prepared.failure !== null || prepared.call === null) {
    return;
  }
  const intent = runner.tools.childCreationIntent(prepared.call);
  if (intent === null)
    return;
  await runner.sink.emit({
    type: 'childCreationPrepared',
    turnId,
    callId: prepared.call_id,
    version: 2,
    childId: intent.id,
    operationId: intent.operation_id,
    binding: intent.binding,
    submissionRequestId: childSubmissionRequestId(intent.id),
  });
}

export function prepareTool(runner: TurnRunner, call: ToolCallIntent, request: ModelRequest, state: RunState, canFollowUp: boolean): PreparedTool {
  const index = state.toolCount;
  if (!canFollowUp)
    throw new RunError('Budget');
  const count = checkedUsizeAdd(index, 1n);
  if (runner.limits.tool_calls !== null && count > runner.limits.tool_calls) {
    throw new RunError('Budget');
  }
  if (state.usedCalls.has(call.callId)) {
    throw rejectedCall(call, request, 'duplicate_call_id', index);
  }
  state.usedCalls.add(call.callId);
  state.toolCount = count;
  return {
    intent: structuredClone(call),
    call: null,
    call_id: runner.ids.nextId(),
    feedback: null,
    failure: null,
    index,
    parallel: false,
  };
}

export async function validateTool(runner: TurnRunner, tool: PreparedTool, request: ModelRequest): Promise<void> {
  const namespace = tool.intent.namespace;
  const route = runner.tools.resolveQualifiedName(namespace, tool.intent.name);
  if (route === 'notFound' || namespace !== null && route !== 'registered') {
    tool.feedback = namespace !== null ? feedback.unsupportedNamespace() : feedback.unknownTool();
    return;
  }
  let call: ToolCall;
  try {
    call = parseToolCall(tool.intent);
  } catch (error) {
    // Preserve the original diagnostic fields. The JSON codec's line/column owner
    // must supply the actual position; absent metadata is not invented here.
    const cause = error instanceof Error ? error.cause : undefined;
    const location = cause !== null && typeof cause === 'object' ? cause as {
      line?: number;
      column?: number;
    } : undefined;
    tool.feedback = feedback.invalidArguments(location?.line !== undefined && location.column !== undefined
      ? `Arguments must be valid JSON (syntax error at line ${location.line}, column ${location.column}).`
      : 'Arguments must be valid JSON.');
    return;
  }
  try {
    tool.feedback = await feedback.validate(runner.tools, call);
  } catch (error) {
    if (!(error instanceof RunError))
      throw error;
    tool.failure = error.code === 'ToolRejected' ? rejectedCall(tool.intent, request, 'executor_validation_rejected', tool.index) : error;
    tool.feedback = feedback.notStarted();
  }
  tool.parallel = tool.feedback === null && runner.tools.supportsParallel(call);
  tool.call = call;
}

export async function finishTools(runner: TurnRunner, turnId: string, queue: ToolQueue, request: RunRequest, context: SamplingContext | null, recordResults: boolean): Promise<void> {
  let failure: RunError | null = null;
  if (!recordResults)
    queue.stopWaiting();
  for (;;) {
    const completed = await queue.nextResult();
    if (completed === null)
      break;
    if (!recordResults || failure?.isEventSink()) {
      queue.releaseResult();
      continue;
    }
    let error: RunError | null = null;
    try {
      await commitTool(runner, turnId, completed, request, context);
    } catch (cause) {
      error = asRunError(cause);
    }
    if (error?.isEventSink()) {
      queue.stopWaiting();
    } else if (error !== null)
      queue.abortWaiting();
    if (error !== null && (failure === null || failurePriority(error) > failurePriority(failure))) {
      failure = error;
    }
    queue.releaseResult();
  }
  if (failure !== null)
    throw failure;
}

export async function commitTool(runner: TurnRunner, turnId: string, completed: CompletedTool, request: RunRequest, context: SamplingContext | null): Promise<void> {
  if (!completed.result.ok)
    throw completed.result.error;
  const execution = completed.result.value;
  const prepared = completed.prepared;
  const output = execution.output;
  const max = runner.limits.tool_output_bytes > BigInt(MAX_NATIVE_ITEM_BYTES) ? runner.limits.tool_output_bytes : BigInt(MAX_NATIVE_ITEM_BYTES);
  if (utf8Length(output.content) > max)
    throw new RunError('Budget');
  const itemId = runner.ids.nextId();
  if (execution.receipt_required) {
    await runner.sink.emit({
      type: 'toolReceiptPending',
      turnId,
      callId: prepared.call_id,
    });
  }
  await runner.sink.emit({
    type: 'itemStarted',
    turnId,
    itemId,
    kind: {
      type: 'toolResult',
      callId: prepared.call_id,
      isError: output.is_error,
    },
  });
  await runner.emitText(turnId, itemId, output.content);
  await runner.sink.emit({
    type: 'itemCompleted',
    turnId,
    itemId,
  });
  if (execution.receipt_required) {
    if (prepared.call === null)
      throw new RunError('EventSink');
    try {
      await runner.tools.resultCommitted(prepared.call);
    } catch (cause) {
      const error = asRunError(cause);
      throw error.code === 'ToolOutcomeUnknownDiagnostic' || error.code === 'EventSinkDiagnostic'
        ? new RunError('EventSinkDiagnostic', error.diagnostic) : new RunError('EventSink');
    }
    await runner.sink.emit({
      type: 'toolReceiptConfirmed',
      turnId,
      callId: prepared.call_id,
    });
  }
  const view = projectToolOutput(output.content, runner.transport.toolOutputPolicy(), runner.limits.tool_output_bytes);
  if (view === null)
    throw new RunError('Budget');
  request.messages.push({
    kind: 'toolResult',
    callId: prepared.intent.callId,
    content: view,
    isError: output.is_error,
  });
  if (context !== null)
    await context.observeToolResult(turnId, request);
  if (execution.canceled)
    throw RunError.fromModel(new ModelError('Canceled'));
  if (prepared.failure !== null)
    throw prepared.failure;
}

export async function finalize(runner: TurnRunner, turnId: string, call: ToolCall, request: RunRequest, state: RunState, canFollowUp: boolean, context: SamplingContext | null): Promise<void> {
  const intent = intentFromCall(call);
  const tool = prepareTool(runner, intent, request, state, canFollowUp);
  await runner.sink.emit({
    type: 'phaseChanged',
    turnId,
    phase: 'runningTools',
  });
  const itemId = runner.ids.nextId();
  await runner.sink.emit({
    type: 'itemAccepted',
    turnId,
    itemId,
    kind: {
      type: 'toolCall',
      callId: tool.call_id,
      name: intent.name,
      providerCallId: intent.callId,
      namespace: null,
    },
    text: intent.rawArgumentsJson,
    phase: null,
    source: null,
  });
  appendItem(request, {
    canonicalItemId: null,
    normalized: { type: 'toolCall', ...intent },
    native: null,
  }, itemId);
  if (context !== null)
    await context.observeItem(turnId, request);
  await validateTool(runner, tool, request);
  await persistToolIntent(runner, turnId, tool);
  const queue = new ToolQueue(runner.tools);
  queue.admit(tool);
  await finishTools(runner, turnId, queue, request, context, true);
}

export function failurePriority(error: RunError): number {
  if (error.code === 'EventSink' || error.code === 'Model' && (error.modelError?.code === 'Persistence' || error.modelError?.code === 'PersistenceDiagnostic')) {
    return 4;
  }
  if (error.code === 'EventSinkDiagnostic')
    return 3;
  if (error.code === 'ToolOutcomeUnknownDiagnostic')
    return 2;
  if (error.code === 'ToolOutcomeUnknown')
    return 1;
  return 0;
}

export function diagnosticIdentifier(value: string): string {
  return value.length !== 0 && value.length <= 128 && /^[A-Za-z0-9_.:/-]+$/u.test(value) ? value : '<invalid identifier>';
}

export function rejectedCall(call: ToolCallIntent, request: ModelRequest, code: string, index: bigint): RunError {
  const detail: {
    [key: string]: JsonValue;
  } = {
    code,
    stage: 'validation',
    toolName: diagnosticIdentifier(call.name),
    providerCallId: diagnosticIdentifier(call.callId),
    advertised: request.tools.some(tool => tool.name === call.name && tool.namespace === call.namespace),
    batchIndex: index,
  };
  if (call.namespace !== null) {
    detail.toolNamespace = diagnosticIdentifier(call.namespace);
  }
  return new RunError('ToolRejectionDiagnostic', new TextDecoder().decode(encodeCanonicalJsonValue(detail)));
}

export function asRunError(error: unknown): RunError {
  if (error instanceof RunError)
    return error;
  if (error instanceof ModelError)
    return RunError.fromModel(error);
  // Unclassified adapter throws are programming errors, not an invented durable result.
  throw error;
}
