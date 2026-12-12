// Original exact prepare proof precedes credentials and every mutable source read.
import type { WorkspaceSubmissionRequest, WorkspaceSubmissionService } from '../../workspace-submission.mts';
import { WorkspaceSubmissionError } from '../../workspace-submission.mts';
import { AgentModelPreparationError, type AgentModelResolver } from '../../model.mts';
import type { QueuePreviewPrepareSource, QueuePreviewPrepareIntent } from '../../../data-interface/sql-immediate/preview-prepare.mts';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../../data-interface/sql-immediate/types.mts';
import { WorkspaceQueuePreviewError } from '../queue-preview.mts';
import { confirmScope, queueRefusal, type ConfirmedScope, type Service } from '../scope.mts';
import { identity as queueIdentity } from '../../../data-interface/sql-immediate/preview-prepare.mts';
import { command } from '../../repository/input-queue/preview-prepare/types.mts';
import { workspaceSessionKind } from '../../workspace-scope.mts';
import { hostFacts, statedPreparation, preparePackage } from '../prepare-owned.mts';
import { askQueue, ownQueueFailure } from '../queue-failure.mts';

export async function prepareQueuePreview(self: WorkspaceSubmissionService, models: AgentModelResolver, intent: QueuePreviewPrepareIntent, request: WorkspaceSubmissionRequest) {
  intent = structuredClone(intent);
  request = structuredClone(request);
  const operation = intent.requestId;
  const database = self.store.sharedAgentConnection();
  await using retention = self.workerRetention();
  let saved;
  try {
    saved = await retention.spawn(() => database.replayQueuePreviewPrepare(intent));
  } catch (cause) {
    throw new WorkspaceQueuePreviewError('Storage', cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, false));
  }
  if (saved !== null && saved !== undefined)
    return saved;
  let prepared;
  try {
    prepared = await models.prepareRetained('Writing', request.model, retention);
  } catch (cause) {
    throw new WorkspaceQueuePreviewError('Storage', modelSelectionFailure(operation, cause));
  }
  const source = {
    store: self.store.clone(),
    request,
    model: {
      identity: structuredClone(prepared.identity()),
      reasoningEffort: prepared.reasoningEffort(),
      serviceTier: prepared.serviceTier(),
    },
  };
  const kindProvider = self.store.sessionKinds()?.provider(workspaceSessionKind(self.store)) ?? null;
  if (kindProvider !== null && kindProvider.prepare !== undefined) {
    // The kind's package prepares the preview in its own transaction (plan 5.18, fourth step): Core states the request as the wire carries it, with the identity of the queue's receipt and the queue's part of the request — Core's frozen command, the input it claims and the revision it expects — and the host's part of the record; the package materializes the submission and settles it through the participant, which runs the queue's admission before the record and books the queue's records after it, as the queue's own preparation did; Core then reads what the queue keeps, as after its own preparation. Every refusal on the way is the preview's own failure, as it was when Core prepared the preview itself.
    let receipt, queueCommand;
    try {
      receipt = queueIdentity(intent);
      queueCommand = command(intent);
    } catch (cause) {
      throw new WorkspaceQueuePreviewError('Storage', cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, false));
    }
    let stated, host;
    try {
      const own = (cause: unknown) => ownQueueFailure('preview', operation, cause);
      stated = await statedPreparation(self, {
        conversation: intent.conversationId,
        request: intent.requestId,
        receipt,
        value: request,
        purpose: {
          compactRevision: null,
          inputId: intent.inputId,
          expectedQueueRevision: intent.expectedQueueRevision.toString(),
          queueCommand,
        },
      }, own);
      host = await hostFacts(self, request, prepared, own);
    } catch (cause) {
      throw new WorkspaceQueuePreviewError('Storage', cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, false));
    }
    try {
      await askQueue(self, 'preview', operation, job => retention.spawn(job), () => preparePackage(self, stated, host, kindProvider));
    } catch (cause) {
      throw new WorkspaceQueuePreviewError('Storage', cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, true));
    }
    try {
      saved = await retention.spawn(() => database.replayQueuePreviewPrepare(intent));
    } catch (cause) {
      throw new WorkspaceQueuePreviewError('Storage', cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, true));
    }
    if (saved !== null && saved !== undefined)
      return saved;
    throw new WorkspaceQueuePreviewError('Storage', workerFailure(operation, true));
  }
  try {
    return await retention.spawn(async () => database.prepareQueuePreview(intent, { ...source, confirmed: await confirmed(self, intent) }));
  } catch (cause) {
    throw new WorkspaceQueuePreviewError('Storage', cause instanceof SqlImmediateFailure ? cause : workerFailure(operation, true));
  }
}

export async function readQueuePreviewPrepareStatus(self: WorkspaceSubmissionService, intent: QueuePreviewPrepareIntent) {
  intent = structuredClone(intent);
  const database = self.store.sharedAgentConnection();
  const operation = intent.requestId;
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(() => database.readQueuePreviewPrepareStatus(intent));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw cause;
    throw workerFailure(operation, false);
  }
}
/** Original cfg(test) callers share this same finite pre-write classification. */
export function modelSelectionFailure(operation: string, cause: unknown) {
  if (!(cause instanceof AgentModelPreparationError))
    throw cause;
  const classifications: Record<AgentModelPreparationError['kind'], string> = {
    Settings: 'model_settings_unavailable',
    Disabled: 'model_provider_disabled',
    Credentials: 'model_credentials_unavailable',
    ChatGptTransportUnavailable: 'chatgpt_transport_unavailable',
    UnsupportedProtocol: 'model_protocol_unsupported',
    Worker: 'model_preparation_worker_unavailable',
    Transport: 'model_transport_unavailable',
  };
  return new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, 'queue-prepare-model-selection', classifications[cause.kind]));
}
/** The package confirms the scope before Core prepares; its transaction then checks the binding alone. */
async function confirmed(self: Service, intent: QueuePreviewPrepareIntent): Promise<ConfirmedScope> {
  try {
    return await confirmScope(self, intent.conversationId, intent.resourceId);
  } catch (cause) {
    throw new WorkspaceQueuePreviewError('Storage', queueRefusal(cause));
  }
}

function workerFailure(operation: string, writing: boolean) {
  return new SqlImmediateFailure(writing ? 'Unknown' : 'Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, writing ? 'queue-preview-prepare' : 'queue-preview-prepare-status', 'worker_join_failed'));
}
