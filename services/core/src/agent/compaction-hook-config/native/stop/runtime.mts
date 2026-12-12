// Original native/stop/runtime.rs, c54f796. The existing task owns audit completion and journal feedback admission.
import { ModelError, type ModelMessage, type ModelRequest, type ModelResponse } from '@research-assistant/agent-core/model';
import { RunError, ToolOutcomeDiagnostic, stopHookLastAssistantMessage, type StopHooks, type StopHookOutcome } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AgentCancellation } from '../../../cancellation.mts';
import type { AgentSessionService } from '../../../service.mts';
import type { SqliteStopHookAudit } from '../../../repository/stop-hook-audit.mts';
import type { StopTarget, StopRequest } from '../../../stop-hook-process.mts';
import { NativeStopHandlers, StopRecordedError } from '../stop.mts';
import { StopPromptCommitError, persistFollowUp } from './commit.mts';

export type NativeStopOutcome = {
  readonly kind: 'Continue';
} | {
  readonly kind: 'Stop';
  readonly reason: string | null;
} | {
  readonly kind: 'FollowUp';
  readonly message: ModelMessage;
};

export class NativeStopError extends Error {
  constructor(readonly kind: 'InvalidOwner' | 'Canceled' | 'Dispatch' | 'Feedback', readonly original?: StopRecordedError | StopPromptCommitError) {
    super(kind === 'InvalidOwner' ? 'stop hook task identity or data owner is invalid' : kind === 'Canceled' ? 'stop hook task canceled' : original?.message, original === undefined ? undefined : { cause: original });
  }
}

export class NativeStopRuntime implements StopHooks {
  constructor(readonly handlers: NativeStopHandlers, readonly service: AgentSessionService, readonly audit: SqliteStopHookAudit, readonly record: SubmissionRecord, readonly signal: AgentCancellation, readonly permission_mode: string, readonly target: StopTarget) { }
  async runNative(turnId: string, request: ModelRequest, response: ModelResponse, stopHookActive: boolean): Promise<NativeStopOutcome> {
    if (!this.audit.belongsTo(this.service) || turnId !== this.record.turn_id || !ownedValueEqual(request.model, this.record.input.model) || isNilUuid(request.requestId)) {
      throw new NativeStopError('InvalidOwner');
    }
    if (this.signal.isCancelled())
      throw new NativeStopError('Canceled');
    const input: StopRequest = {
      conversation_id: this.record.conversation_id,
      turn_id: turnId,
      model: structuredClone(this.record.input.model),
      permission_mode: this.permission_mode,
      stop_hook_active: stopHookActive,
      last_assistant_message: stopHookLastAssistantMessage(response),
      target: structuredClone(this.target),
    };
    let result;
    try {
      result = await this.handlers.runRecorded(input, this.audit, this.signal.cancelled());
    } catch (error) {
      if (!(error instanceof StopRecordedError))
        throw error;
      throw new NativeStopError('Dispatch', error);
    }
    if (result === null) {
      if (this.signal.isCancelled())
        throw new NativeStopError('Canceled');
      return { kind: 'Continue' };
    }
    if (this.signal.isCancelled() || result.canceled) {
      throw new NativeStopError('Canceled');
    }
    const resolution = result.resolution();
    switch (resolution.kind) {
      case 'Canceled': throw new NativeStopError('Canceled');
      case 'Stop': return { kind: 'Stop', reason: resolution.reason };
      case 'Continue': return { kind: 'Continue' };
      case 'FollowUp': {
        let message;
        try {
          message = await persistFollowUp(this.service, this.record, result, this.signal.signalOwner.signal);
        } catch (error) {
          if (!(error instanceof StopPromptCommitError))
            throw error;
          throw new NativeStopError('Feedback', error);
        }
        if (this.signal.isCancelled())
          throw new NativeStopError('Canceled');
        return { kind: 'FollowUp', message };
      }
    }
  }
  async run(turnId: string, request: ModelRequest, response: ModelResponse, stopHookActive: boolean): Promise<StopHookOutcome> {
    try {
      const result = await this.runNative(turnId, request, response, stopHookActive);
      return result.kind === 'Continue' ? { kind: 'continue' } : result.kind === 'Stop' ? { kind: 'stop' } : { kind: 'followUp', message: result.message };
    } catch (error) {
      if (!(error instanceof NativeStopError))
        throw error;
      if (error.kind === 'Canceled')
        throw RunError.fromModel(new ModelError('Canceled'));
      throw this.runnerError(error);
    }
  }
  runnerError(error: NativeStopError): RunError {
    if (error.kind === 'Canceled') {
      return RunError.fromModel(new ModelError('Canceled'));
    }
    const detail = error.original;
    const sqliteCode = error.kind === 'Dispatch' && detail instanceof StopRecordedError && detail.kind === 'Storage' && detail.original !== null && typeof detail.original === 'object' && 'errno' in detail.original && typeof detail.original.errno === 'number' ? detail.original.errno : null;
    const itemId = error.kind === 'Feedback' && detail instanceof StopPromptCommitError && detail.kind === 'Commit' ? detail.item_id : null;
    let phase: string;
    let cause: string;
    let operation: string | null;
    if (error.kind === 'InvalidOwner') {
      phase = 'validate';
      cause = 'invalid_owner';
      operation = null;
    } else if (error.kind === 'Dispatch' && detail instanceof StopRecordedError) {
      phase = detail.kind === 'Dispatch' ? 'dispatch' : 'audit';
      cause = detail.kind === 'Storage' ? 'storage_failure' : detail.kind === 'Dispatch' ? 'dispatch_failure' : 'clock_unavailable';
      operation = detail.invocation_id;
    } else if (error.kind === 'Feedback' && detail instanceof StopPromptCommitError) {
      phase = 'feedback';
      cause = detail.kind === 'Unmanaged' ? 'unmanaged_store' : detail.kind === 'NoFollowUp' ? 'missing_follow_up' : 'commit_failure';
      operation = detail.invocation_id;
    } else {
      throw error;
    }
    const value: Record<string, JsonValue> = {
      code: 'stop_hook_failure',
      phase,
      safeCause: cause,
      conversationId: this.record.conversation_id,
      turnId: this.record.turn_id,
      requestId: this.record.request_id,
    };
    if (operation !== null)
      value.operationId = operation;
    if (itemId !== null)
      value.resultId = itemId;
    try {
      if (sqliteCode !== null)
        value.sqliteExtendedCode = BigInt(sqliteCode);
      return new RunError('EventSinkDiagnostic', ToolOutcomeDiagnostic.tryFromValue(value));
    } catch {
      return new RunError('EventSink');
    }
  }
}
