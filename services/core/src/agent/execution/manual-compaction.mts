// Original execution/manual_compaction.rs: CompactTask owns a confirmed journal revision, never command text.
import { randomUUID } from 'node:crypto';
import { ModelError } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { ToolRegistration, ToolRegistry } from '@research-assistant/agent-core/tool-registry';
import { TokenBudgetTools } from '@research-assistant/agent-core/context/token-budget/tools';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import type { SubmissionStore, ImageMaterializer } from '@research-assistant/agent-core/submission';
import type { AgentExecution } from '../execution.mts';
import type { AgentSessionService, SubmissionAdmission } from '../service.mts';
import { ServiceTurnSink } from '../turn-sink.mts';
import { SubmissionTools, definitions } from '../source-tools.mts';
import { resource } from '../context-session/resource-grants.mts';
import { NativeTokenBudgetTools } from './token-budget-tools.mts';

export interface CompactionStart {
  conversation_id: ConversationId;
  request_id: string;
  expected_revision: bigint;
}

export async function startCompaction(this: AgentExecution, service: AgentSessionService, submissions: SubmissionStore, id: ConversationId, requestId: string, materializer: ImageMaterializer | null): Promise<SubmissionAdmission> {
  const expected = (await service.open(id)).seq();
  return this.startConfirmedCompaction(service, submissions, {
    conversation_id: id,
    request_id: requestId,
    expected_revision: expected,
  }, materializer);
}

export async function startConfirmedCompaction(this: AgentExecution, service: AgentSessionService, submissions: SubmissionStore, scope: CompactionStart, materializer: ImageMaterializer | null): Promise<SubmissionAdmission> {
  return service.startCompactSubmission(submissions, scope.conversation_id, scope.request_id, scope.expected_revision, async (record, history, signal) => {
    await using retainedMcp = this.mcpOwner?.retain() ?? null;
    const sink = new ServiceTurnSink(service, scope.conversation_id, scope.request_id, signal.signalOwner.signal);
    const retained = new Map();
    let failure: RunError | null = null;
    try {
      const tokenBudget = NativeTokenBudgetTools.new(this, service, record, signal);
      const budgetTools = new TokenBudgetTools(tokenBudget);
      const sourceTools = new SubmissionTools(record);
      let registry;
      try {
        registry = ToolRegistry.fromRegistrations([
          this.hostTools.borrowed(),
          budgetTools.registration(),
          ToolRegistration.new(record.input.context.some(source => resource(source) !== null) ? [] : definitions(record), sourceTools),
        ]);
      } catch {
        throw RunError.fromModel(new ModelError('InvalidRequest'));
      }
      await this.request(service, submissions, record, history, {
        canonicalOut: null,
        retainedImagesOut: retained,
        compactOnly: true,
        signal,
        materializer,
        toolDefinitions: registry.definitions(),
      });
      if (signal.isCancelled())
        throw RunError.fromModel(new ModelError('Canceled'));
    } catch (cause) {
      failure = cause as RunError;
    }
    if (failure?.isEventSink()) {
      // A post-compact hook may fail while its audit/context result is being
      // persisted after the window itself and its item have already committed.
      // Close that durable turn as failed before propagating the recovery gate;
      // otherwise reconciliation would mark the completed compaction item
      // interrupted and lose the installed window's terminal distinction.
      try {
        const current = await service.open(scope.conversation_id);
        const turn = current.turn(record.turn_id);
        const installed = await service.activeContextCheckpoint(scope.conversation_id);
        const item = installed === null ? undefined : turn?.items.get(installed.window_id);
        if (current.activeTurn() === record.turn_id && installed?.turn_id === record.turn_id && item?.kind.type === 'contextCompaction' && item.completed && !item.interrupted) {
          await sink.emit({
            type: 'turnFinished',
            turnId: record.turn_id,
            outcome: 'failed',
          });
        }
      } catch {
        // Keep the original event-sink error and recovery requirement.
      }
      throw failure;
    }
    let current;
    try {
      current = await service.open(scope.conversation_id);
    } catch {
      throw new RunError('EventSink');
    }
    const turn = current.turn(record.turn_id);
    if (!turn)
      throw new RunError('EventSink');
    const hasAttempt = turn.attempts.size !== 0;
    const noModelReset = this.compactionStrategy?.binding().kind === 'reset_window';
    if (failure !== null && !hasAttempt && !noModelReset && failure.modelError?.code !== 'Canceled') {
      const attemptId = randomUUID();
      await sink.emit({
        type: 'phaseChanged',
        turnId: record.turn_id,
        phase: 'runningModel',
      });
      await sink.emit({
        type: 'modelRequestStarted',
        turnId: record.turn_id,
        attemptId,
        model: record.input.model,
      });
      await sink.emit({
        type: 'modelRequestFailed',
        turnId: record.turn_id,
        attemptId,
        error: failure.message,
        retryable: false,
        category: failure.failureCategory(),
      });
    }
    await (signal.isCancelled() ? sink.withoutSignal() : sink).emit({
      type: 'turnFinished',
      turnId: record.turn_id,
      outcome: failure === null ? 'completed' : failure.modelError?.code === 'Canceled' ? 'canceled' : 'failed',
    });
    if (failure !== null)
      throw failure;
  });
}
