// Original diagnostic retains successor identity only; never file text or provider bodies.
import { RunError, ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Host } from '../shell.mts';

export function transitionError(host: Host, cause: string) {
  const detail: Record<string, JsonValue> = {
    code: 'WORKSPACE_SUCCESSOR_UNCONFIRMED',
    phase: 'successor-preparation',
    safeCause: cause,
    conversationId: host.record.conversation_id,
    requestId: host.record.request_id,
    turnId: host.record.turn_id,
    contextSnapshotId: host.record.context_snapshot_id,
    resourceId: host.binding.resource_id,
  };
  const request = host.transitionRequest;
  if (request !== null) {
    detail.operationId = request.requestId;
    detail.leaseId = request.leaseId;
    detail.resultId = request.predecessorDeliveryId;
  }
  let diagnostic;
  try {
    diagnostic = ToolOutcomeDiagnostic.tryFromValue(detail);
  } catch {
    return new RunError('ToolOutcomeUnknown');
  }
  return new RunError('ToolOutcomeUnknownDiagnostic', diagnostic);
}
