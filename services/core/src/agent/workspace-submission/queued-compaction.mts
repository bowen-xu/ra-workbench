// Original queued compact: exact proof wins before model credentials and mutable sources.
import type { WorkspaceSubmissionRequest, WorkspaceSubmissionService } from '../workspace-submission.mts';
import { WorkspaceSubmissionError } from '../workspace-submission.mts';
import { AgentModelPreparationError, type AgentModelResolver } from '../model.mts';
import type { PrepareSource, PrepareIntent, ReadIntent, SettleIntent } from '../repository/input-queue/queued-compaction.mts';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { Error as E } from '../workspace-queued-compaction.mts';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import { confirmScope, queueRefusal, type ConfirmedScope, type Service } from './scope.mts';
import { workspaceSessionKind } from '../workspace-scope.mts';
import { hostFacts, statedPreparation, preparePackage } from './prepare-owned.mts';
import { askQueue, ownQueueFailure } from './queue-failure.mts';
import { prepareReceiptIdentity } from '../../data-interface/sql-immediate/queued-compaction.mts';
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { SqlMutationError } from '../../data-interface/sql-immediate/types.mts';
import { prepareCommand } from '../repository/input-queue/queued-compaction/types.mts';

export async function prepareQueuedCompaction(self: WorkspaceSubmissionService, models: AgentModelResolver, intent: PrepareIntent, request: WorkspaceSubmissionRequest) {
  intent = structuredClone(intent);
  request = structuredClone(request);
  if (rustTrim(request.text) !== '/compact' || request.conversationId !== intent.conversationId
    || request.requestId !== intent.requestId || request.context.resourceId !== intent.resourceId) {
    throw new E('Invalid');
  }
  const operation = intent.requestId;
  const conversation = intent.conversationId;
  const database = self.store.sharedAgentConnection();
  await using retention = self.workerRetention();
  let saved;
  try {
    saved = await retention.spawn(() => database.replayQueuedCompactionPrepare(intent));
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? E.data(cause, conversation, operation, operation) : workerFailure(conversation, operation, operation, false, 'queued-compact-replay');
  }
  if (saved !== null && saved !== undefined)
    return saved;
  const selection = request.model;
  request = { ...request, model: null };
  let prepared;
  try {
    prepared = await models.prepareRetained('Writing', selection, retention);
  } catch (cause) {
    if (!(cause instanceof AgentModelPreparationError))
      throw cause;
    throw E.preparation(new WorkspaceSubmissionError('Model', cause));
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
    // The kind's package prepares the queued compaction in its own transaction (plan 5.18, fourth step): Core states the request as the wire carries it, with the identity of the compaction's receipt — the family's own, over Core's frozen command of the request — and the queue's part of the request, and the host's part of the record; the package materializes the submission and settles it through the participant, which admits the request before the record, freezes the compaction's revision after it and books the queue's records last, as the queue's own preparation did; Core then replays what the queue keeps, as after its own preparation. Every refusal on the way is the compaction's own failure, as it was when Core prepared it itself.
    let frozen: string;
    try {
      frozen = prepareCommand(intent);
    } catch (cause) {
      if (cause instanceof SqlMutationError && cause.kind === 'Domain' && cause.original instanceof CatalogError) {
        throw E.data(new SqlImmediateFailure('Domain', cause.original), conversation, operation, operation);
      }
      throw workerFailure(conversation, operation, operation, false, 'queued-compact-replay');
    }
    let stated, host;
    try {
      const own = (cause: unknown) => ownQueueFailure('compaction', operation, cause);
      stated = await statedPreparation(self, {
        conversation: intent.conversationId,
        request: intent.requestId,
        receipt: prepareReceiptIdentity(intent.requestId, frozen),
        value: request,
        purpose: {
          compactRevision: null,
          inputId: intent.inputId,
          expectedQueueRevision: intent.expectedQueueRevision.toString(),
          queueCommand: frozen,
          expectedRevision: intent.expectedRevision.toString(),
          previousRequestId: intent.previousRequestId,
        },
      }, own);
      host = await hostFacts(self, request, prepared, own);
    } catch (cause) {
      if (cause instanceof SqlImmediateFailure) {
        throw E.data(cause, conversation, operation, operation);
      }
      throw workerFailure(conversation, operation, operation, false, 'queued-compact-prepare');
    }
    try {
      await askQueue(self, 'compaction', operation, job => retention.spawn(job), () => preparePackage(self, stated, host, kindProvider));
    } catch (cause) {
      throw cause instanceof SqlImmediateFailure ? E.data(cause, conversation, operation, operation) : workerFailure(conversation, operation, operation, true, 'queued-compact-prepare');
    }
    try {
      saved = await retention.spawn(() => database.replayQueuedCompactionPrepare(intent));
    } catch (cause) {
      throw cause instanceof SqlImmediateFailure ? E.data(cause, conversation, operation, operation) : workerFailure(conversation, operation, operation, true, 'queued-compact-prepare');
    }
    if (saved !== null && saved !== undefined)
      return saved;
    throw workerFailure(conversation, operation, operation, true, 'queued-compact-prepare');
  }
  try {
    return await retention.spawn(async () => database.prepareQueuedCompaction(intent, {
      ...source,
      confirmed: await confirmed(self, intent, conversation, operation, operation),
    }));
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? E.data(cause, conversation, operation, operation) : workerFailure(conversation, operation, operation, true, 'queued-compact-prepare');
  }
}

export async function readQueuedCompaction(self: WorkspaceSubmissionService, intent: ReadIntent) {
  intent = structuredClone(intent);
  const operation = intent.requestId ?? intent.inputId;
  const database = self.store.sharedAgentConnection();
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(async () => {
      await confirmed(self, intent, intent.conversationId, intent.requestId, operation);
      return database.readQueuedCompaction(intent);
    });
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? E.data(cause, intent.conversationId, intent.requestId, operation) : workerFailure(intent.conversationId, intent.requestId, operation, false, 'queued-compact-read');
  }
}

export async function settleQueuedCompaction(self: WorkspaceSubmissionService, intent: SettleIntent) {
  intent = structuredClone(intent);
  const database = self.store.sharedAgentConnection();
  try {
    await using retention = self.workerRetention();
    return await retention.spawn(async () => {
      await confirmed(self, intent, intent.conversationId, intent.requestId, intent.operationId);
      return database.settleQueuedCompaction(intent);
    });
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? E.data(cause, intent.conversationId, intent.requestId, intent.operationId) : workerFailure(intent.conversationId, intent.requestId, intent.operationId, true, 'queued-compact-settle');
  }
}
/** The package confirms the scope before Core reads, prepares or settles; its transaction then checks the binding alone. */
async function confirmed(self: Service, intent: PrepareIntent | ReadIntent | SettleIntent, conversation: string, request: string | null, operation: string): Promise<ConfirmedScope> {
  try {
    return await confirmScope(self, intent.conversationId, intent.resourceId);
  } catch (cause) {
    throw E.data(queueRefusal(cause), conversation, request, operation);
  }
}

function workerFailure(conversation: string, request: string | null, operation: string, writing: boolean, phase: string) {
  return E.data(new SqlImmediateFailure(writing ? 'Unknown' : 'Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, phase, 'queued_compact_worker_result_unavailable')), conversation, request, operation);
}
