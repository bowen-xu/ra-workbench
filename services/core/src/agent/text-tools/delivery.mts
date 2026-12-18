// Finalization retains the original released-workspace proof and result acknowledgement transaction.
import { randomUUID } from 'node:crypto';
import type { TextTools } from './index.mts';
import type { ToolCall } from '@research-assistant/agent-core/model';
import { RunError, ToolOutcomeDiagnostic, type ToolOutput } from '@research-assistant/agent-core/runner';
import * as deliveryTool from '../workspace-delivery-tool.mts';
import * as commands from '../workspace-delivery-commands.mts';
import { Scope, Confirmation, Error as WorkspaceError } from '../workspace-commands.mts';
import { jsonText, errorText } from './json.mts';

export async function deliveryResultCommitted(self: TextTools, call: ToolCall) {
  try {
    await commands.proofTransaction(self.store, tx => commands.confirmResultIn(tx, self.record, call.callId));
  } catch (cause) {
    const detail = {
      code: 'workspace_delivery_result_unconfirmed',
      phase: 'confirm_result',
      safeCause: errorText(cause),
      conversationId: self.record.conversation_id,
      requestId: self.record.request_id,
      turnId: self.record.turn_id,
      contextSnapshotId: self.record.context_snapshot_id,
    };
    try {
      throw new RunError('EventSinkDiagnostic', ToolOutcomeDiagnostic.tryFromValue(detail));
    } catch (error) {
      if (error instanceof RunError)
        throw error;
      throw new RunError('EventSink');
    }
  }
}

export async function deliveryCall(self: TextTools): Promise<ToolCall | null> {
  if (await self.version() !== 2n)
    return null;
  if (self.deliveryAttempted) {
    const current = self.fileWorkspace?.currentLease(self.record) ?? null;
    const attempted = self.deliveryLease;
    const changed = current !== null && attempted !== null && current !== attempted;
    if (!changed)
      return self.previous.finalizationCall();
  }
  const backend = self.fileBackend();
  try {
    await backend.receipt();
  } catch {
    return self.previous.finalizationCall();
  }
  const previous = await self.previous.finalizationCall();
  if (previous !== null)
    return previous;
  try {
    if (await backend.changesEmpty())
      return null;
  } catch { }
  return {
    namespace: null,
    rawArgumentsJson: null,
    callId: randomUUID(),
    name: deliveryTool.NAME,
    arguments: {},
  };
}

export async function deliverFiles(self: TextTools, callId: string): Promise<ToolOutput> {
  const attempted = self.deliveryAttempted;
  self.deliveryAttempted = true;
  if (attempted) {
    const current = self.fileWorkspace?.currentLease(self.record) ?? null;
    const previous = self.deliveryLease;
    if (current === null || previous === null || current === previous) {
      throw new RunError('ToolOutcomeUnknown');
    }
  }
  const backend = self.fileBackend();
  let receipt, binding;
  try {
    receipt = await backend.receipt();
    binding = await backend.deliveryBinding();
  } catch {
    throw new RunError('ToolRejected');
  }
  if (self.deliveryLease !== null && self.deliveryLease !== binding.lease_id) {
    self.deliverySealed = false;
  }
  self.deliveryLease = binding.lease_id;
  if (binding.conversation_id !== receipt.conversation_id || binding.request_id !== receipt.request_id || binding.resource_id !== receipt.resource_id || binding.turn_id !== self.record.turn_id || binding.context_snapshot_id !== self.record.context_snapshot_id) {
    throw new RunError('ToolRejected');
  }
  if (!self.deliverySealed) {
    let released: boolean;
    try {
      released = await self.previous.releaseForFinalization();
    } catch {
      throw new RunError('ToolOutcomeUnknown');
    }
    if (!released) {
      try {
        await backend.sealForDelivery();
      } catch {
        throw new RunError('ToolUnavailable');
      }
    }
    self.deliverySealed = true;
  }
  const scope = new Scope(receipt.conversation_id, receipt.request_id, receipt.resource_id, self.record.context_snapshot_id);
  const confirmation = new Confirmation(new Scope(binding.conversation_id, binding.request_id, binding.resource_id, binding.context_snapshot_id), binding.turn_id, binding.lease_id, binding.manifest_hash);
  let response;
  try {
    response = await self.store.workspaceDeliveryTools().deliver(scope, self.record.turn_id, confirmation);
  } catch {
    throw new RunError('ToolOutcomeUnknown');
  }
  if (!response.complete)
    throw new RunError('ToolOutcomeUnknown');
  const request: commands.Acknowledge = { scope: response.request.scope, turnId: response.request.turnId };
  let proof;
  try {
    proof = await commands.verifyRunningWithCall(self.store, request, response.request.requestId, callId, binding);
  } catch (cause) {
    if (!(cause instanceof WorkspaceError))
      throw cause;
    throw deliveryProofError(request, cause);
  }
  return confirmedDelivery(response, proof);
}

export function deliveryProofError(request: commands.Acknowledge, error: WorkspaceError): RunError {
  const detail = {
    code: 'workspace_delivery_proof_unavailable',
    phase: 'verify_delivery',
    safeCause: errorText(error),
    conversationId: request.scope.conversationId,
    requestId: request.scope.requestId,
    turnId: request.turnId,
    resourceId: request.scope.resourceId,
    contextSnapshotId: request.scope.contextSnapshotId,
  };
  try {
    return new RunError('ToolOutcomeUnknownDiagnostic', ToolOutcomeDiagnostic.tryFromValue(detail));
  } catch {
    return new RunError('ToolOutcomeUnknown');
  }
}

export function confirmedDelivery(response: deliveryTool.ResultInput, proof: commands.RunningProof): ToolOutput {
  if (!response.complete)
    throw new RunError('ToolOutcomeUnknown');
  const [status, message] = proof === 'Applied' ? ['complete', response.message] : proof === 'Rejected' ? ['rejected', 'File changes were rejected; no application was confirmed.'] : ['unchanged', 'The released workspace has no file changes.'];
  return {
    is_error: false,
    content: jsonText({
      status,
      message,
      requestId: response.request.scope.requestId,
    }),
  };
}
