import { CheckpointStoreError } from '@research-assistant/agent-core/context/checkpoint-store';
// Original execution/compaction_hooks.rs: audit commits finish in the existing task through cancellation.
import { ModelError, type ModelMessage } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { withoutContext, type CompactionHookRequest } from '@research-assistant/agent-core/context/compaction-hooks';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AgentExecution } from '../execution.mts';
import type { AgentSessionService } from '../service.mts';
import type { AgentCancellation } from '../cancellation.mts';
import { HandlerCollector } from './compaction-hooks/handlers.mts';

export async function runCompactSessionStart(this: AgentExecution, service: AgentSessionService, record: SubmissionRecord, signal: AgentCancellation): Promise<ModelMessage[]> {
  if (signal.isCancelled())
    throw RunError.fromModel(new ModelError('Canceled'));
  for (;;) {
    let window;
    try {
      window = await service.takeCompactSessionStart(record.conversation_id);
    } catch (cause) {
      if (cause instanceof CheckpointStoreError && cause.code === 'PersistenceDiagnostic') {
        throw RunError.fromModel(new ModelError('PersistenceDiagnostic', cause.diagnostic));
      }
      throw new RunError('EventSink');
    }
    if (window === null)
      break;
    await this.runCompactionHook(service, {
      operation_id: window.window_id,
      conversation_id: record.conversation_id,
      turn_id: record.turn_id,
      phase: window.phase,
      model: this.model,
      stage: 'sessionStartCompact',
    }, signal);
  }
  let contexts;
  try {
    contexts = await service.compactHookContexts(record.conversation_id);
  } catch {
    throw new RunError('EventSink');
  }
  return contexts.filter(batch => batch.turn_id === record.turn_id).flatMap(batch => batch.contexts.map(text => ({ kind: 'developer', text })));
}

export async function runCompactionHook(this: AgentExecution, service: AgentSessionService, request: CompactionHookRequest, signal: AgentCancellation): Promise<void> {
  if (signal.isCancelled())
    throw RunError.fromModel(new ModelError('Canceled'));
  const hooks = this.compactionHooks;
  if (hooks === null)
    return;
  try {
    hooks.validateRequest(request);
  } catch {
    throw RunError.fromModel(new ModelError('Unavailable'));
  }
  const ids = hooks.handlerIdsFor(request);
  const collector = HandlerCollector.new(request, ids);
  if (collector === null)
    throw new RunError('EventSink');
  try {
    await service.recordCompactionHook(request, { kind: 'started' }, ids);
  } catch {
    throw new RunError('EventSink');
  }
  hooks.notify(request, { kind: 'started' });
  // Explicit AbortSignal is the migrated Future-Drop hook; concrete hook owner must observe it.
  const controller = new AbortController();
  const running = hooks.runWithHandlerObserver(request, collector, controller.signal);
  const result = signal.isCancelled() ? (controller.abort(), withoutContext('canceled')) : await Promise.race([running, signal.cancelled().then(() => {
      controller.abort();
      return withoutContext('canceled');
    })]);
  const outcome = result.outcome, handlers = collector.completed(outcome);
  if (handlers === null)
    throw new RunError('EventSink');
  let prepared;
  try {
    prepared = await hooks.prepareContext(request, result);
  } catch {
    throw new RunError('EventSink');
  }
  if (prepared.outcome !== outcome)
    throw new RunError('EventSink');
  try {
    await service.recordCompactionHookResult(request, prepared, handlers);
  } catch {
    throw new RunError('EventSink');
  }
  hooks.notify(request, { kind: 'completed', outcome });
  if (signal.isCancelled() || outcome === 'stop' || outcome === 'canceled') {
    throw RunError.fromModel(new ModelError('Canceled'));
  }
}
