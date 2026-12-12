// Original execution/compaction/reset.rs; Apache-2.0 Codex e363b08c token-budget reset.
// Copyright 2025 OpenAI. Durable CAS/commit gate remains the application owner.
import { randomUUID } from 'node:crypto';
import { v7 as nowV7 } from '../../../runtime/uuid.mts';
import { ModelError, type ModelMessage, type ToolDefinition, type ModelRequest } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { prepareCompaction, type CompactionPhase, type CompactionStrategy } from '@research-assistant/agent-core/context/compaction-strategy';
import { storeMessages, validateContextCheckpoint, type ContextCheckpoint } from '@research-assistant/agent-core/context/checkpoint';
import { TokenBudgetContext } from '@research-assistant/agent-core/context/token-budget';
import type { CompactionHookRequest } from '@research-assistant/agent-core/context/compaction-hooks';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import { sameModel, canceled, type AgentExecution } from '../../execution.mts';
import type { AgentSessionService } from '../../service.mts';
import type { AgentCancellation } from '../../cancellation.mts';
import { ServiceTurnSink } from '../../turn-sink.mts';
import { MAX_CHECKPOINT_BYTES } from '../../repository/context-windows.mts';
import { compactionError, installationError } from '../compaction.mts';

export async function resetContextWindow(this: AgentExecution, service: AgentSessionService, record: SubmissionRecord, history: ConversationProjection, previous: ContextCheckpoint | null, phase: CompactionPhase, signal: AgentCancellation, fresh: readonly ModelMessage[], tools: readonly ToolDefinition[], strategy: CompactionStrategy): Promise<ModelMessage[]> {
  const binding = strategy.binding();
  if (binding.kind !== 'reset_window' || strategy.retentionPolicy() !== 'resetWindow' || !sameModel(binding.model, this.model) || !sameModel(strategy.executionModel(), this.model)) {
    throw RunError.fromModel(new ModelError('UnsupportedCapability'));
  }
  const canonical = [...fresh];
  let current: ModelMessage | undefined;
  if (phase === 'pre_turn') {
    current = canonical.pop();
    if (current?.kind !== 'user') {
      throw RunError.fromModel(new ModelError('InvalidRequest'));
    }
  }
  const windowId = nowV7();
  let hook: CompactionHookRequest = {
    operation_id: windowId,
    conversation_id: record.conversation_id,
    turn_id: record.turn_id,
    phase,
    model: this.model,
    stage: 'preCompact',
  };
  await this.runCompactionHook(service, hook, signal);
  if (this.transport.tokenBudgetPolicy() !== null && this.transport.contextAccounting()?.budget != null) {
    let identity;
    try {
      identity = await service.prepareTokenBudgetWindow(record.conversation_id, record.turn_id);
    } catch {
      throw new RunError('EventSink');
    }
    const hint = await canceled(signal, () => service.threadHint(record.conversation_id));
    canonical.push(new TokenBudgetContext({
      conversation_id: record.conversation_id,
      first_window_id: identity.first,
      previous_window_id: identity.current,
      window_id: windowId,
      thread_hint: hint,
    }).intoMessage());
  }
  const guidance = this.transport.tokenBudgetPolicy()?.guidanceFragment();
  if (guidance != null)
    canonical.push({ kind: 'developer', text: guidance });
  let candidate;
  try {
    candidate = await canceled(signal, abort => prepareCompaction(strategy, {
      operation_id: windowId,
      conversation_id: record.conversation_id,
      turn_id: record.turn_id,
      history_revision: history.seq(),
      phase,
      binding,
      source: {
        capturedHistory: null,
        requestId: windowId,
        model: this.model,
        messages: [],
        tools: [],
        maxOutputTokens: this.maxOutputTokens,
        parallelToolCalls: false,
        reasoningEffort: record.input.reasoningEffort,
      },
      max_result_bytes: BigInt(MAX_CHECKPOINT_BYTES),
    }, abort));
  } catch (cause) {
    throw cause instanceof RunError ? cause : compactionError(cause);
  }
  if (candidate.response_id !== null || candidate.usage.inputTokens !== null || candidate.usage.outputTokens !== null) {
    throw RunError.fromModel(new ModelError('InvalidStream'));
  }
  const window: ContextCheckpoint = {
    schema_version: canonical.some(message => message.kind === 'developer') ? 3 : 2,
    window_id: windowId,
    conversation_id: record.conversation_id,
    turn_id: record.turn_id,
    source_watermark: history.seq(),
    previous_window_id: previous?.window_id ?? null,
    binding: candidate.binding,
    credential_scope_id: candidate.credential_scope_id,
    phase,
    output: candidate.output,
    retained: [],
    canonical_context: { before_retained: 0n, messages: storeMessages(canonical) },
  };
  try {
    validateContextCheckpoint(window, BigInt(MAX_CHECKPOINT_BYTES));
  } catch (cause) {
    throw compactionError(cause);
  }
  const replacement: ModelMessage[] = [{ kind: 'system', text: this.systemInstructions }, ...canonical, ...(current ? [current] : [])];
  this.checkContextWindow(replacement, tools, window);
  const nextRequest: ModelRequest = {
    capturedHistory: null,
    requestId: randomUUID(),
    model: this.model,
    messages: replacement,
    tools: [...tools],
    maxOutputTokens: this.maxOutputTokens,
    parallelToolCalls: false,
    reasoningEffort: record.input.reasoningEffort,
  };
  await canceled(signal, abort => this.transport.validateCompactionWindow(window, nextRequest, abort));
  const sink = new ServiceTurnSink(service, record.conversation_id, record.request_id, signal.signalOwner.signal);
  let expected;
  try {
    expected = (await service.open(record.conversation_id)).seq();
  } catch {
    throw new RunError('EventSink');
  }
  await sink.emit({
    type: 'itemStarted',
    turnId: record.turn_id,
    itemId: windowId,
    kind: { type: 'contextCompaction' },
  });
  if (expected === 0xffffffffffffffffn)
    throw new RunError('Budget');
  try {
    await service.installContextCheckpoint(window, expected + 1n, signal.clone());
  } catch (cause) {
    throw installationError(cause);
  }
  await sink.emit({
    type: 'itemCompleted',
    turnId: record.turn_id,
    itemId: windowId,
  });
  hook = { ...hook, stage: 'postCompact' };
  await this.runCompactionHook(service, hook, signal);
  if (phase === 'mid_turn') {
    replacement.push(...await this.runCompactSessionStart(service, record, signal));
  }
  return replacement;
}
