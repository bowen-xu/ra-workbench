import { WindowUsageSample } from '../context-usage.mts';
import { CheckpointStoreError } from '@research-assistant/agent-core/context/checkpoint-store';
// Original execution/sampling.rs: post-tool-batch safe point; shared runner is sole sample/queue owner.
import { ModelError, type ModelMessage, type ModelRequest, type ModelResponse } from '@research-assistant/agent-core/model';
import { RunError, SamplingContext, type PreparedSamplingContext, type StopHooks } from '@research-assistant/agent-core/runner';
import type { ContextCheckpoint } from '@research-assistant/agent-core/context/checkpoint';
import type { TokenBudgetDecision } from '@research-assistant/agent-core/context/token-budget';
import type { SubmissionStore, SubmissionRecord } from '@research-assistant/agent-core/submission';
import { sameModel, type AgentExecution, type RetainedUserImages } from '../execution.mts';
import type { AgentSessionService } from '../service.mts';
import type { AgentCancellation } from '../cancellation.mts';
import type { NativeTokenBudgetTools } from './token-budget-tools.mts';
import { restore } from './sampling-skills.mts';
import { capture } from './request-history-ref.mts';
import { hydrateTrailingTmpImages, stripEphemeralVisualMessages } from '../tmp-files.mts';

export class NativeSamplingContext extends SamplingContext {
  constructor(readonly execution: AgentExecution, readonly service: AgentSessionService, readonly submissions: SubmissionStore, readonly record: SubmissionRecord, readonly signal: AgentCancellation, readonly canonical: readonly ModelMessage[], readonly retainedImages: RetainedUserImages, readonly tokenBudget: NativeTokenBudgetTools | null, readonly stopHookOwner: StopHooks | null) {
    super();
  }
  override stopHooks(): StopHooks | null {
    return this.stopHookOwner;
  }
  private check(turn: string, request: ModelRequest): void {
    if (turn !== this.record.turn_id || !sameModel(request.model, this.execution.model)) {
      throw RunError.fromModel(new ModelError('InvalidRequest'));
    }
  }
  private async checkpoint(): Promise<ContextCheckpoint | null> {
    let saved;
    try {
      saved = await this.service.activeContextCheckpoint(this.record.conversation_id);
    } catch {
      throw new RunError('EventSink');
    }
    return this.execution.consumingCheckpoint(saved);
  }
  override async observeItem(turn: string, request: ModelRequest): Promise<void> {
    this.check(turn, request);
    this.tokenBudget?.observe(turn, request);
  }
  override async observeNaturalEnd(turn: string, request: ModelRequest): Promise<void> {
    this.check(turn, request);
    if (this.signal.isCancelled()) {
      throw RunError.fromModel(new ModelError('Canceled'));
    }
    if (this.tokenBudget !== null) {
      await this.budgetDecision(turn, request, await this.checkpoint(), false);
    }
  }
  override async observeResponse(turn: string, request: ModelRequest, response: ModelResponse): Promise<void> {
    this.check(turn, request);
    const window = await this.checkpoint();
    const accounting = this.execution.transport.contextAccounting();
    if (accounting !== null) {
      accounting.observeResponse(request, response, window);
      await accounting.estimator.persistAutoCompaction(window);
    }
    const estimated = !response.actualModelObserved || !sameModel(response.actualModel, request.model) || response.usage.inputTokens === null || response.usage.outputTokens === null ? accounting?.estimateWindow(request.model, request.messages, request.tools, window) ?? null : null;
    try {
      await this.service.recordContextUsage(this.record.conversation_id, new WindowUsageSample({
        turnId: turn,
        requestId: request.requestId,
        windowId: window?.window_id ?? null,
        model: request.model,
        actualModel: response.actualModel,
        actualModelObserved: response.actualModelObserved,
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
        estimatedTokens: estimated,
        budget: accounting?.budget ?? null,
        scope: accounting?.estimator.autoCompactionScope() ?? 'total',
      }));
    } catch {
      throw new RunError('EventSink');
    }
    this.tokenBudget?.observe(turn, request);
  }
  override async observeToolResult(turn: string, request: ModelRequest): Promise<void> {
    this.tokenBudget?.observe(turn, request);
  }
  override async prepare(turn: string, sourceRequest: ModelRequest, _pending: boolean): Promise<PreparedSamplingContext> {
    this.check(turn, sourceRequest);
    if (this.signal.isCancelled()) {
      throw RunError.fromModel(new ModelError('Canceled'));
    }
    let request = { ...sourceRequest, messages: stripEphemeralVisualMessages(sourceRequest.messages) };
    const previous = await this.checkpoint();
    await this.execution.transport.contextAccounting()?.prepareAutoCompaction(request.model, request.messages, request.tools, previous);
    const decision = await this.budgetDecision(turn, request, previous, true);
    const requested = decision?.rollover ?? false;
    const attachTmpVisuals = async (base: ModelRequest, windowCheckpoint: ContextCheckpoint | null): Promise<ModelRequest> => {
      const tmpDir = this.service.agentTmpDirectory();
      if (tmpDir === null || !this.execution.transport.capabilities().vision) {
        return base;
      }
      const hydrated = await hydrateTrailingTmpImages(tmpDir, base.messages);
      if (hydrated.length === base.messages.length) {
        return base;
      }
      try {
        this.execution.checkContextWindow(hydrated, base.tools, windowCheckpoint);
        return { ...base, messages: hydrated };
      } catch {
        // Keep text-only tool results when attaching visual frames would exceed window budget.
        return base;
      }
    };
    if (!requested && !this.execution.shouldCompactContext(request.messages, request.tools, previous)) {
      if (decision !== null) {
        const position = request.messages.findLastIndex(message => ['assistant', 'canonicalOutput', 'toolResult'].includes(message.kind));
        if (position === -1)
          throw RunError.fromModel(new ModelError('InvalidRequest'));
        request.messages.splice(position + 1, 0, ...[decision.reminder, decision.fallback].filter(text => text !== null).map(text => ({ kind: 'developer' as const, text })));
      }
      this.execution.checkContextWindow(request.messages, request.tools, previous);
      return { request: await attachTmpVisuals(request, previous), compacted: false };
    }
    let history;
    try {
      history = await this.service.open(this.record.conversation_id);
    } catch {
      throw new RunError('EventSink');
    }
    if (history.activeTurn() !== turn)
      throw new RunError('EventSink');
    const canonical = [...this.canonical];
    const skills = await restore(this.submissions, this.record, history);
    if (skills.length !== 0) {
      canonical.push({
        kind: 'user',
        content: skills,
        sourceItemId: null,
      });
    }
    const messages = await this.execution.compactHistory(this.service, this.record, history, previous, 'mid_turn', this.signal, request.messages, canonical, request.tools, this.retainedImages);
    request = {
      ...request,
      messages,
      capturedHistory: capture(history, history.seq()),
    };
    return { request: await attachTmpVisuals(request, previous), compacted: true };
  }
  async budgetDecision(turn: string, request: ModelRequest, previous: ContextCheckpoint | null, followUp: boolean): Promise<TokenBudgetDecision | null> {
    if (this.tokenBudget === null)
      return null;
    const policy = this.execution.transport.tokenBudgetPolicy();
    const accounting = this.execution.transport.contextAccounting();
    if (policy === null || accounting === null) {
      throw RunError.fromModel(new ModelError('UnsupportedCapability'));
    }
    const status = policy.status(accounting, request.model, request.messages, request.tools, previous);
    try {
      return await this.service.tokenBudgetDecision(this.record.conversation_id, turn, policy, status, followUp);
    } catch (cause) {
      if (cause instanceof CheckpointStoreError && cause.code === 'PersistenceDiagnostic') {
        throw RunError.fromModel(new ModelError('PersistenceDiagnostic', cause.diagnostic));
      }
      throw new RunError('EventSink');
    }
  }
}
