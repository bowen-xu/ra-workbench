// Original agent/child_submission.rs, c54f796: uncertain admission never authorizes a second child.
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { catalogDataFailureCode, childSubmissionRequestId, CatalogMutationError, type CatalogDataFailure } from '@research-assistant/agent-core/conversation';
import { RunError, ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import { uuidV5 } from '../data-interface/operation-identity.mts';
import type { ArchiveCommandError } from './catalog-commands.mts';

export class SubmissionFailure {
  constructor(readonly childId: string, readonly requestId: string, readonly operationId: string, readonly reason: ArchiveCommandError) { }
  toJSON(): Readonly<Record<string, JsonValue>> {
    return {
      childId: this.childId,
      requestId: this.requestId,
      operationId: this.operationId,
      reason: this.reason.toJSON(),
    };
  }
}
export const SubmissionFailureSerde = defineSerde<SubmissionFailure>({
  kind: 'custom',
  read() {
    throw new Error('child submission failure is serialize-only');
  },
  write(value) {
    return (value as SubmissionFailure).toJSON();
  },
});

export function uncertain(error: unknown): boolean {
  if (!(error instanceof CatalogMutationError))
    throw error;
  return error.kind === 'domain' || ['Unknown', 'Partial', 'ExternalUnknown', 'RecoveryRequired', 'Corrupt', 'Conflict'].includes((error.failure as CatalogDataFailure).kind);
}

export function toolError(failure: SubmissionFailure, child: string, parent: string, turn: string, context: string): RunError {
  const expectedRequest = childSubmissionRequestId(child);
  const expectedOperation = uuidV5(child, Buffer.from('agent.child.submission.persist:v1'));
  if (failure.childId !== child || failure.requestId !== expectedRequest || failure.operationId !== expectedOperation || failure.reason.kind !== 'Data') {
    return new RunError('ToolOutcomeUnknown');
  }
  const data = failure.reason.original as CatalogDataFailure;
  const detail = data.diagnostic;
  if (detail.operationId !== expectedOperation) {
    return new RunError('ToolOutcomeUnknown');
  }
  try {
    return new RunError('ToolOutcomeUnknownDiagnostic', ToolOutcomeDiagnostic.tryFromValue({
      code: catalogDataFailureCode(data.kind),
      phase: detail.phase,
      safeCause: detail.safeCause,
      conversationId: parent,
      turnId: turn,
      contextSnapshotId: context,
      resultId: child,
      requestId: expectedRequest,
      journalRequestId: expectedOperation,
      sqliteCode: detail.sqliteCode,
      sqliteExtendedCode: writeShape({ kind: 'option', item: { kind: 'i32' } }, detail.sqliteExtendedCode),
    }));
  } catch {
    return new RunError('ToolOutcomeUnknown');
  }
}
