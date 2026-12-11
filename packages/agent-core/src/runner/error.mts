// Original runner/error.rs classification and From<ModelError> persistence barrier, c54f796.
import { ModelError } from '../model/types.mts';
import type { FailureCategory } from '../protocol/index.mts';
import { ToolOutcomeDiagnostic } from './error/diagnostic.mts';

export { ToolOutcomeDiagnostic, InvalidToolOutcomeDiagnostic } from './error/diagnostic.mts';
const MESSAGES = {
  ToolRejected: 'tool request rejected',
  ToolNotFound: 'tool handler not found',
  ToolUnavailable: 'tool execution unavailable',
  HostFinalizationFailed: 'host_finalization_failed: host finalization did not complete',
  ToolOutcomeUnknown: 'tool_outcome_unknown: tool execution outcome requires recovery',
  EventSink: 'run event persistence failed',
  Budget: 'run budget exhausted',
} as const;
export type RunErrorCode = keyof typeof MESSAGES | 'Model' | 'ToolRejectionDiagnostic' | 'ToolArguments' | 'ToolOutcomeUnknownDiagnostic' | 'EventSinkDiagnostic';

export class RunError extends Error {
  readonly modelError: ModelError | undefined;
  readonly diagnostic: ToolOutcomeDiagnostic | undefined;
  readonly detail: string | undefined;
  constructor(readonly code: RunErrorCode, payload?: ModelError | ToolOutcomeDiagnostic | string) {
    const model = payload instanceof ModelError ? payload : undefined;
    const diagnostic = payload instanceof ToolOutcomeDiagnostic ? payload : undefined;
    const detail = typeof payload === 'string' ? payload : undefined;
    super(code === 'Model' ? model?.message : code === 'ToolRejectionDiagnostic' ? `tool request rejected: ${detail}`
      : code === 'ToolArguments' ? `invalid tool arguments: ${detail}` : code === 'ToolOutcomeUnknownDiagnostic' ? `tool_outcome_unknown: ${diagnostic}`
        : code === 'EventSinkDiagnostic' ? `run event persistence failed: ${diagnostic}` : MESSAGES[code as keyof typeof MESSAGES], model === undefined ? undefined : { cause: model });
    this.name = 'RunError';
    this.modelError = model;
    this.diagnostic = diagnostic;
    this.detail = detail;
  }
  static fromModel(error: ModelError): RunError {
    if (error.code === 'Persistence')
      return new RunError('EventSink');
    if (error.code === 'PersistenceDiagnostic' && error.diagnostic !== undefined) {
      const detail = error.diagnostic;
      try {
        return new RunError('EventSinkDiagnostic', ToolOutcomeDiagnostic.tryFromValue({
          code: 'context_persistence_failure',
          phase: detail.phase,
          safeCause: detail.safe_cause,
          conversationId: detail.conversation_id,
          sqliteExtendedCode: detail.sqlite_extended_code === null ? null : BigInt(detail.sqlite_extended_code),
        }));
      } catch {
        return new RunError('EventSink');
      }
    }
    return new RunError('Model', error);
  }
  isEventSink(): boolean {
    return this.code === 'EventSink' || this.code === 'EventSinkDiagnostic'
      || this.code === 'Model' && (this.modelError?.code === 'Persistence' || this.modelError?.code === 'PersistenceDiagnostic');
  }
  failureCategory(): FailureCategory {
    if ([
      "ToolRejected",
      "ToolNotFound",
      "ToolRejectionDiagnostic",
      "ToolUnavailable",
      "HostFinalizationFailed",
      "ToolArguments",
    ].includes(this.code)) {
      return 'toolRound';
    }
    if (this.code === 'ToolOutcomeUnknown' || this.code === 'ToolOutcomeUnknownDiagnostic') {
      return 'recovery';
    }
    if (this.isEventSink())
      return 'persistence';
    if (this.code === 'Budget')
      return 'admission';
    return this.modelError === undefined ? 'provider' : modelFailureCategory(this.modelError);
  }
}

export function modelFailureCategory(error: ModelError): FailureCategory {
  if (error.code === 'Persistence' || error.code === 'PersistenceDiagnostic') {
    return 'persistence';
  }
  if ([
    "Unavailable",
    "TimedOut",
    "ConnectionFailed",
    "ResponseReadFailed",
    "RateLimited",
    "HttpRateLimited",
    "ServerOverloaded",
    "InternalServerError",
  ].includes(error.code)
    || error.code === 'UnexpectedStatus' && error.status !== undefined && error.status >= 500 && error.status <= 599) {
    return 'providerTemporaryUnavailable';
  }
  return 'provider';
}
