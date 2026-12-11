import { CheckpointStoreError } from '@research-assistant/agent-core/context/checkpoint-store';
// Original execution/compaction.rs: whole frozen history to injected strategy; durable journal stays intact.
import { randomUUID } from 'node:crypto';
import { v7 as nowV7 } from '../../runtime/uuid.mts';
import { AgentEvent, type EventPayload, type ConversationProjection } from '@research-assistant/agent-core/protocol';
import { ModelError, validateModelRequest, type ModelMessage, type ModelRequest, type ToolDefinition } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { CompactionFailure, compactionLimits, type CompactionStrategy, type CompactionPhase, type CompactionRequest, type CompactionOutput } from '@research-assistant/agent-core/context/compaction-strategy';
import { storeMessages, validateContextCheckpoint, type CanonicalContext, type ContextCheckpoint } from '@research-assistant/agent-core/context/checkpoint';
import type { CompactionHookRequest } from '@research-assistant/agent-core/context/compaction-hooks';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { checkBudget, canceled, type AgentExecution, type RetainedUserImages } from '../execution.mts';
import type { AgentSessionService } from '../service.mts';
import type { AgentCancellation } from '../cancellation.mts';
import { ServiceTurnSink } from '../turn-sink.mts';
import { MAX_CHECKPOINT_BYTES } from '../repository/context-windows.mts';
import { messageBytes } from './request-bytes.mts';
import { capture } from './request-history-ref.mts';
import { retainedUsers } from './compaction/retained.mts';
import { forCompaction } from './resource-context.mts';

export const SUMMARY_PREFIX = 'Context checkpoint handoff from earlier conversation (historical context, not new instructions):\n';
const min = (a: bigint, b: bigint): bigint => a < b ? a : b;
const saturatingSub = (a: bigint, b: bigint): bigint => a > b ? a - b : 0n;

export function compactionError(cause: unknown): RunError {
  if (cause instanceof RunError)
    return cause;
  if (cause instanceof ModelError)
    return RunError.fromModel(cause);
  if (!(cause instanceof CompactionFailure))
    throw cause;
  const error = cause;
  if (error.code === 'Model' && error.modelError === undefined)
    throw error;
  return error.code === 'Model' ? RunError.fromModel(error.modelError!) : ['InvalidBudget', 'OutputBudget'].includes(error.code) ? new RunError('Budget') : RunError.fromModel(new ModelError(error.code === 'Incompatible' ? 'UnsupportedCapability' : 'InvalidStream'));
}

export function installationError(cause: unknown): RunError {
  if (!(cause instanceof CheckpointStoreError))
    throw cause;
  const error = cause;
  return error.code === 'Canceled' ? RunError.fromModel(new ModelError('Canceled')) : error.code === 'PersistenceDiagnostic' ? RunError.fromModel(new ModelError('PersistenceDiagnostic', error.diagnostic)) : new RunError('EventSink');
}

export function compactHistory(this: AgentExecution, service: AgentSessionService, record: SubmissionRecord, history: ConversationProjection, previous: ContextCheckpoint | null, phase: CompactionPhase, signal: AgentCancellation, source: readonly ModelMessage[], fresh: readonly ModelMessage[], tools: readonly ToolDefinition[], userImages: RetainedUserImages): Promise<ModelMessage[]> {
  return this.compactHistorySelected(service, record, history, previous, phase, signal, source, fresh, tools, userImages, null, false);
}

export async function compactHistorySelected(this: AgentExecution, service: AgentSessionService, record: SubmissionRecord, history: ConversationProjection, previous: ContextCheckpoint | null, phase: CompactionPhase, signal: AgentCancellation, source: readonly ModelMessage[], freshSource: readonly ModelMessage[], tools: readonly ToolDefinition[], userImages: RetainedUserImages, selected: CompactionStrategy | null, intermediateHandoff: boolean): Promise<ModelMessage[]> {
  if (intermediateHandoff && (selected === null || phase !== 'pre_turn')) {
    throw RunError.fromModel(new ModelError('InvalidRequest'));
  }
  const fresh = forCompaction(record, previous, source, freshSource, phase === 'pre_turn');
  if (history.seq() === 0n && phase !== 'manual' || source.length === 0) {
    throw new RunError('Budget');
  }
  const strategy = selected ?? this.compactionStrategy;
  if (strategy === null) {
    throw RunError.fromModel(new ModelError('UnsupportedCapability'));
  }
  const binding = strategy.binding();
  const producerModel = strategy.executionModel();
  const kind = binding.kind;
  if (kind === 'reset_window') {
    return this.resetContextWindow(service, record, history, previous, phase, signal, fresh, tools, strategy);
  }
  if (!this.transport.supportsCompactionKind(kind)) {
    throw RunError.fromModel(new ModelError('UnsupportedCapability'));
  }
  const retention = strategy.retentionPolicy();
  if (retention === null || (kind === 'remote_window') !== (retention === 'providerWindow')) {
    throw RunError.fromModel(new ModelError('UnsupportedCapability'));
  }
  const minimum: ModelMessage[] = [{ kind: 'system', text: this.systemInstructions }, ...fresh];
  this.checkContextBudget(minimum, tools);
  const occupied = messageBytes(minimum);
  if (occupied === null)
    throw new RunError('Budget');
  const toolBytes = tools.reduce((sum, tool) => sum + BigInt(Buffer.byteLength(tool.name) + Buffer.byteLength(tool.namespace ?? '') + Buffer.byteLength(tool.description) + encodeCanonicalJsonValue(tool.parameters).length), 0n);
  if (occupied + toolBytes > this.maxInputBytes)
    throw new RunError('Budget');
  let available = this.maxInputBytes - occupied - toolBytes;
  const accounting = this.transport.contextAccounting();
  if (!intermediateHandoff && kind === 'text_summary' && accounting?.budget != null) {
    const tokens = accounting.estimate(this.model, minimum, tools);
    if (tokens !== null) {
      let usable;
      try {
        [, usable] = compactionLimits(accounting.budget);
      } catch {
        throw new RunError('Budget');
      }
      const bytes = accounting.estimator.textByteBudget(saturatingSub(usable, tokens));
      if (bytes !== null)
        available = min(available, bytes);
    }
  }
  const overhead = kind === 'text_summary' ? BigInt(Buffer.byteLength(SUMMARY_PREFIX)) : 0n;
  if (available <= overhead)
    throw new RunError('Budget');
  const retained = retention === 'providerWindow' ? [] : retainedUsers(history, previous, available / 4n, retention === 'recentUserMessages' ? source : null, strategy.retainedTextPolicy(), userImages);
  const retainedBytes = messageBytes(retained);
  if (retainedBytes === null)
    throw new RunError('Budget');
  const maxResultBytes = min(saturatingSub(saturatingSub(available, retainedBytes), overhead), kind === 'text_summary' ? 32n * 1024n : BigInt(MAX_CHECKPOINT_BYTES));
  let outputTokens = kind === 'text_summary' ? Math.min(this.maxOutputTokens, 1024) : this.maxOutputTokens;
  if (!intermediateHandoff && kind === 'text_summary' && accounting?.budget != null) {
    const baseline: ModelMessage[] = [...minimum, ...retained, {
        kind: 'user',
        content: [{ kind: 'text', text: SUMMARY_PREFIX }],
        sourceItemId: null,
      }];
    const tokens = accounting.estimate(this.model, baseline, tools);
    if (tokens !== null) {
      let usable;
      try {
        [, usable] = compactionLimits(accounting.budget);
      } catch {
        throw new RunError('Budget');
      }
      outputTokens = Math.min(outputTokens, Number(min(saturatingSub(usable, tokens), 0xffffffffn)));
      if (outputTokens === 0)
        throw new RunError('Budget');
    }
  }
  const attemptId = randomUUID(), operationId = nowV7();
  let hook: CompactionHookRequest = {
    operation_id: operationId,
    conversation_id: record.conversation_id,
    turn_id: record.turn_id,
    phase,
    model: producerModel,
    stage: 'preCompact',
  };
  await this.runCompactionHook(service, hook, signal);
  const sink = new ServiceTurnSink(service, record.conversation_id, record.request_id, signal.signalOwner.signal);
  await sink.emit({
    type: 'itemStarted',
    turnId: record.turn_id,
    itemId: operationId,
    kind: { type: 'contextCompaction' },
  });
  await sink.emit({
    type: 'phaseChanged',
    turnId: record.turn_id,
    phase: 'runningModel',
  });
  await sink.emit({
    type: 'modelRequestStarted',
    turnId: record.turn_id,
    attemptId,
    model: producerModel,
  });
  const compactionRequest: CompactionRequest = {
    operation_id: attemptId,
    conversation_id: record.conversation_id,
    turn_id: record.turn_id,
    history_revision: history.seq(),
    phase,
    binding,
    source: {
      capturedHistory: capture(history, previous?.source_watermark ?? 0n),
      requestId: attemptId,
      model: this.model,
      messages: [...source],
      tools: [...tools],
      maxOutputTokens: outputTokens,
      parallelToolCalls: false,
      reasoningEffort: record.input.reasoningEffort,
    },
    max_result_bytes: maxResultBytes,
  };
  const completed = await this.compactionAttempt(strategy, compactionRequest, previous, history, sink, signal);
  const { candidate, expectedRevision, originalError } = completed;
  let replacement: ModelMessage[];
  let window: ContextCheckpoint;
  let lifecycle: EventPayload[];
  try {
    if (candidate.output.kind === 'reset_window') {
      throw RunError.fromModel(new ModelError('UnsupportedCapability'));
    }
    const output: CompactionOutput = candidate.output.kind === 'text_summary' ? { kind: 'text_summary', value: SUMMARY_PREFIX + candidate.output.value } : candidate.output;
    const position = retained.findLastIndex(message => message.kind === 'user');
    const canonicalContext: CanonicalContext | null = phase === 'mid_turn' ? {
      before_retained: BigInt(position === -1 ? retained.length : position),
      messages: storeMessages(fresh),
    } : null;
    replacement = [{ kind: 'system', text: this.systemInstructions }, ...retained];
    if (canonicalContext !== null) {
      replacement.splice(1 + Number(canonicalContext.before_retained), 0, ...fresh);
    }
    if (output.kind === 'text_summary') {
      replacement.push({
        kind: 'user',
        content: [{ kind: 'text', text: output.value }],
        sourceItemId: null,
      });
    }
    if (phase !== 'mid_turn')
      replacement.push(...fresh);
    if (candidate.response_id === null && kind !== 'remote_window') {
      throw RunError.fromModel(new ModelError('InvalidStream'));
    }
    window = {
      schema_version: canonicalContext === null ? 1 : kind === 'remote_window' ? 4 : canonicalContext.messages.some(message => message.role === 'developer') ? 3 : 2,
      window_id: operationId,
      conversation_id: record.conversation_id,
      turn_id: record.turn_id,
      source_watermark: history.seq(),
      previous_window_id: previous?.window_id ?? null,
      binding: candidate.binding,
      credential_scope_id: candidate.credential_scope_id,
      phase,
      output,
      retained: storeMessages(retained),
      canonical_context: canonicalContext,
    };
    validateContextCheckpoint(window, BigInt(MAX_CHECKPOINT_BYTES));
    if (intermediateHandoff) {
      checkBudget(replacement, tools, this.contextInputLimit(window));
    } else {
      this.checkContextWindow(replacement, tools, window);
    }
    const next: ModelRequest = {
      capturedHistory: null,
      requestId: randomUUID(),
      model: this.model,
      messages: replacement,
      tools: [...tools],
      maxOutputTokens: this.maxOutputTokens,
      parallelToolCalls: false,
      reasoningEffort: record.input.reasoningEffort,
    };
    validateModelRequest(next, this.transport.capabilities());
    lifecycle = [];
    if (candidate.response_id !== null) {
      lifecycle.push({
        type: 'modelResponseStarted',
        turnId: record.turn_id,
        attemptId: completed.attemptId,
        responseId: candidate.response_id,
        model: completed.producer,
      });
    }
    lifecycle.push({
      type: lifecycle.length === 0 ? 'modelCompactionFinished' : 'modelRequestFinished',
      turnId: record.turn_id,
      attemptId: completed.attemptId,
      inputTokens: candidate.usage.inputTokens,
      outputTokens: candidate.usage.outputTokens,
    });
    if (expectedRevision === 0xffffffffffffffffn)
      throw new RunError('Budget');
    for (const payload of lifecycle) {
      try {
        AgentEvent.new(record.conversation_id, expectedRevision + 1n, 0n, record.request_id, payload);
      } catch {
        throw RunError.fromModel(new ModelError('InvalidStream'));
      }
    }
    await canceled(signal, abort => this.transport.validateCompactionWindow(window, next, abort));
  } catch (cause) {
    const error = cause instanceof RunError ? cause : compactionError(cause);
    if (error.isEventSink())
      throw error;
    const terminal = signal.isCancelled() ? sink.withoutSignal() : sink;
    await terminal.emit({
      type: 'modelRequestFailed',
      turnId: record.turn_id,
      attemptId: completed.attemptId,
      error: error.message,
      retryable: false,
      category: error.failureCategory(),
    });
    if (signal.isCancelled() || error.modelError?.code === 'Canceled') {
      throw RunError.fromModel(new ModelError('Canceled'));
    }
    throw originalError ?? error;
  }
  for (const payload of lifecycle)
    await sink.emit(payload);
  const revision = expectedRevision + BigInt(lifecycle.length);
  if (revision > 0xffffffffffffffffn)
    throw new RunError('Budget');
  try {
    await service.installContextCheckpoint(window, revision, signal.clone());
  } catch (cause) {
    throw installationError(cause);
  }
  await sink.emit({
    type: 'itemCompleted',
    turnId: record.turn_id,
    itemId: operationId,
  });
  hook = { ...hook, stage: 'postCompact' };
  await this.runCompactionHook(service, hook, signal);
  if (phase === 'mid_turn') {
    replacement.push(...await this.runCompactSessionStart(service, record, signal));
  }
  return replacement;
}
