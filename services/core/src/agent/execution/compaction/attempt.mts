// Original execution/compaction/attempt.rs: supplier policy permits at most one current-model fallback.
import { randomUUID } from 'node:crypto';
import { ModelError } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { prepareCompaction, CompactionFailure, sameCompactionBinding, type CompactionRequest, type CompactionCandidate, type CompactionStrategy } from '@research-assistant/agent-core/context/compaction-strategy';
import { prepareModelInput } from '@research-assistant/agent-core/context/remote-compaction-input';
import type { ContextCheckpoint } from '@research-assistant/agent-core/context/checkpoint';
import type { ConversationProjection, ModelIdentity } from '@research-assistant/agent-core/protocol';
import { canceled, sameModel, type AgentExecution } from '../../execution.mts';
import type { AgentCancellation } from '../../cancellation.mts';
import type { ServiceTurnSink } from '../../turn-sink.mts';
import { projectHistoryToolResults } from '../request.mts';
import { compactionError } from '../compaction.mts';

export interface CompletedAttempt {
  candidate: CompactionCandidate;
  attemptId: string;
  producer: ModelIdentity;
  expectedRevision: bigint;
  originalError: RunError | null;
}

export async function compactionAttempt(this: AgentExecution, selected: CompactionStrategy, request: CompactionRequest, previous: ContextCheckpoint | null, history: ConversationProjection, sink: ServiceTurnSink, signal: AgentCancellation): Promise<CompletedAttempt> {
  let strategy = selected;
  let originalError: RunError | null = null;
  for (;;) {
    const attemptId = request.operation_id;
    let expectedRevision;
    try {
      expectedRevision = (await sink.service.open(sink.conversationId)).seq();
    } catch {
      throw new RunError('EventSink');
    }
    try {
      const candidate = await canceled(signal, async (abort) => {
        await this.transport.authorizeRequest(request.source, abort);
        let prepared = {
          ...request,
          source: { ...request.source, messages: [...request.source.messages] },
        };
        const policy = strategy.toolOutputPolicy();
        if (policy !== null) {
          try {
            projectHistoryToolResults(prepared.source.messages, history, policy, this.limits.tool_output_bytes);
          } catch (cause) {
            const error = cause as RunError;
            throw error.code === 'Budget' ? new CompactionFailure('InvalidBudget') : error.modelError !== undefined ? new CompactionFailure('Model', error.modelError) : new CompactionFailure('InvalidOutput');
          }
        }
        if (prepared.binding.kind !== 'text_summary') {
          const producer = strategy.executionModel();
          const accounting = strategy.inputAccounting() ?? (sameModel(producer, this.model) ? this.transport.contextAccounting() : null);
          if (accounting !== null) {
            prepared = {
              ...prepared,
              source: {
                ...prepared.source,
                messages: prepareModelInput(producer, accounting, prepared.source.messages, prepared.source.tools, previous),
              },
            };
          }
        }
        return prepareCompaction(strategy, prepared, abort);
      });
      return {
        candidate,
        attemptId,
        producer: strategy.executionModel(),
        expectedRevision,
        originalError,
      };
    } catch (cause) {
      const error = cause instanceof RunError ? cause : compactionError(cause);
      if (error.isEventSink())
        throw error;
      const terminal = signal.isCancelled() ? sink.withoutSignal() : sink;
      await terminal.emit({
        type: 'modelRequestFailed',
        turnId: request.turn_id,
        attemptId,
        error: error.message,
        retryable: false,
        category: error.failureCategory(),
      });
      if (signal.isCancelled() || error.modelError?.code === 'Canceled') {
        throw RunError.fromModel(new ModelError('Canceled'));
      }
      const allowed = originalError === null && error.modelError !== undefined && strategy.allowsCurrentModelFallback(error.modelError);
      const current = this.compactionStrategy;
      if (!allowed || current === null || !sameCompactionBinding(current.binding(), request.binding) || !sameModel(current.executionModel(), this.model) || current.retentionPolicy() !== strategy.retentionPolicy()) {
        throw originalError ?? error;
      }
      originalError = error;
      strategy = current;
      const operationId = randomUUID();
      request = {
        ...request,
        operation_id: operationId,
        source: { ...request.source, requestId: operationId },
      };
      await sink.emit({
        type: 'modelRequestStarted',
        turnId: request.turn_id,
        attemptId: operationId,
        model: strategy.executionModel(),
      });
    }
  }
}
