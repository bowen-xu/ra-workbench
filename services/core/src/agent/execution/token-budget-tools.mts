// Original execution/token_budget_tools.rs: exact-turn adapter, no tool-owned compaction runner.
import { ModelError, checkModelSignal, type ModelRequest } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import type { TokenBudgetPolicy } from '@research-assistant/agent-core/context/token-budget';
import type { TokenBudgetToolRuntime } from '@research-assistant/agent-core/context/token-budget/tools';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { sameModel, type AgentExecution } from '../execution.mts';
import type { AgentSessionService } from '../service.mts';
import type { AgentCancellation } from '../cancellation.mts';

export class NativeTokenBudgetTools implements TokenBudgetToolRuntime {
  request: ModelRequest | null = null;
  constructor(readonly execution: AgentExecution, readonly service: AgentSessionService, readonly record: SubmissionRecord, readonly signal: AgentCancellation, readonly policy: TokenBudgetPolicy) { }
  static new(execution: AgentExecution, service: AgentSessionService, record: SubmissionRecord, signal: AgentCancellation): NativeTokenBudgetTools | null {
    const policy = execution.transport.tokenBudgetPolicy();
    return policy === null ? null : new NativeTokenBudgetTools(execution, service, record, signal, policy);
  }
  observe(turn: string, request: ModelRequest): void {
    if (turn !== this.record.turn_id || !sameModel(request.model, this.record.input.model) || !sameModel(request.model, this.execution.model)) {
      throw RunError.fromModel(new ModelError('InvalidRequest'));
    }
    this.request = structuredClone(request);
  }
  private check(signal?: AbortSignal): void {
    if (this.signal.isCancelled()) {
      throw RunError.fromModel(new ModelError('Canceled'));
    }
    checkModelSignal(signal);
  }
  async authorize(signal?: AbortSignal): Promise<void> {
    this.check(signal);
    const binding = this.execution.compactionStrategy?.binding();
    if (!sameModel(this.record.input.model, this.execution.model) || !binding || !sameModel(binding.model, this.execution.model) || binding.kind !== 'reset_window') {
      throw RunError.fromModel(new ModelError('UnsupportedCapability'));
    }
    let history;
    try {
      history = await this.service.open(this.record.conversation_id);
    } catch {
      throw new RunError('EventSink');
    }
    this.check(signal);
    if (history.activeTurn() !== this.record.turn_id) {
      throw RunError.fromModel(new ModelError('InvalidRequest'));
    }
  }
  async requestNewWindow(signal?: AbortSignal): Promise<void> {
    await this.authorize(signal);
    this.check(signal);
    try {
      await this.service.newContextRequest(this.record.conversation_id, this.record.turn_id, false);
    } catch {
      throw new RunError('EventSink');
    }
    this.check(signal);
  }
  async tokensRemaining(signal?: AbortSignal): Promise<bigint | null> {
    await this.authorize(signal);
    const request = this.request;
    if (!request)
      throw RunError.fromModel(new ModelError('InvalidRequest'));
    let checkpoint;
    try {
      checkpoint = await this.service.activeContextCheckpoint(this.record.conversation_id);
    } catch {
      throw new RunError('EventSink');
    }
    this.check(signal);
    checkpoint = this.execution.consumingCheckpoint(checkpoint);
    const accounting = this.execution.transport.contextAccounting();
    if (!accounting) {
      throw RunError.fromModel(new ModelError('UnsupportedCapability'));
    }
    this.check(signal);
    return this.policy.status(accounting, request.model, request.messages, request.tools, checkpoint).base_window_tokens_remaining;
  }
}
