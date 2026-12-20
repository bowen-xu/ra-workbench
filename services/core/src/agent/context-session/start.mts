// Original context_session/start.rs: exact saved snapshot, epoch, queue and sole retained task owner.
import { randomUUID } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { ModelTransport } from '@research-assistant/agent-core/model';
import type { SubmissionInput, SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { SqlImmediateFailure, SqlImmediateDiagnostic } from '../../data-interface/sql-immediate/types.mts';
import type { AppStore } from '../../storage/index.mts';
import type { AgentModelResolver } from '../../ai/agent-configuration.mts';
import { RejectingToolExecutor } from '../composed-tools.mts';
import { executionModeForModel, executionProfileForHost, type AgentExecutionProfile } from '../execution-profile.mts';
import type { GoalContinuationCoordinator, GoalContinuationStarter } from '../goal-continuation.mts';
import { startPrepared, type SessionKind, type SessionStartFailure } from '../session-start.mts';
import { SqliteSubmissionStore } from '../repository/submissions.mts';
import { SqliteSteeringStore } from '../repository/steering.mts';
import { AgentSessionService } from '../service.mts';
import { StartResponse } from '../submission-response.mts';
import { mcpRuntimeForConversation } from '../child-runtime.mts';
import { registration as applicationRegistration } from '../skills/application.mts';
import { GENERAL } from '../host-instructions.mts';
import { ConfirmationSerde, type Confirmation } from '../queue-contract.mts';
import { Error } from './error.mts';
import { restore, preview as toPreview, type Preview } from './index.mts';
import { admitManaged } from './queue.mts';

export interface Request {
  conversationId: string;
  requestId: string;
  contextSnapshotId: string;
  queue: Confirmation | null;
  resumeQueue: boolean;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    queue: { shape: { kind: 'option', item: ConfirmationSerde.shape } },
    resumeQueue: { shape: { kind: 'bool' }, default: false },
  },
});

export class GuardedError extends globalThis.Error {
  constructor(readonly kind: 'Context' | 'Storage' | 'RecoveryRequired', readonly original?: Error | SqlImmediateFailure) {
    super(kind === 'RecoveryRequired' ? kind : String(original));
  }
  toWire(): unknown {
    return this.kind === 'RecoveryRequired' ? { code: 'recoveryRequired' } : { code: this.kind === 'Context' ? 'context' : 'storage', reason: this.original };
  }
}
export type StartStatus = {
  type: 'admitted';
  preview: Preview;
} | {
  type: 'started' | 'startedUnobserved' | 'startedSettled' | 'legacyStartedSettled' | 'legacyStartedObserved';
  result: StartResponse;
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export interface StartStatusResponse {
  schemaVersion: number;
  intent: Request;
  expectedEpoch: string;
  status: StartStatus;
}
export const agentReadContextStartStatus = (store: AppStore, sessions: AgentSessionService, request: Request, expectedEpoch: string) => readStatus(store, sessions, request, expectedEpoch);

export async function readStatus(store: AppStore, sessions: AgentSessionService, request: Request, expectedEpoch: string): Promise<StartStatusResponse> {
  if ([request.conversationId, request.requestId, request.contextSnapshotId].some(isNilUuid)) {
    throw new GuardedError('Context', new Error('InvalidInput'));
  }
  const database = store.sharedAgentConnection();
  if (!sessions.ownsData(database))
    throw new GuardedError('RecoveryRequired');
  let observed;
  try {
    await database.checkCatalogEpoch(request.requestId, expectedEpoch, 'context-start-status-epoch');
    observed = await database.inspectContextStart(request);
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? new GuardedError('Storage', cause) : new GuardedError('RecoveryRequired');
  }
  let status: StartStatus;
  if (observed.kind === 'admitted') {
    status = {
      type: 'admitted',
      preview: { ...toPreview(observed.record), queue: request.queue },
    };
  } else if (observed.kind === 'started') {
    let retained;
    try {
      retained = sessions.tasks().findTurnReceipt(request.conversationId, observed.turnId);
    } catch {
      throw new GuardedError('RecoveryRequired');
    }
    const result = new StartResponse(request.conversationId, request.requestId, observed.turnId, retained?.runId() ?? null, true, observed.outcome);
    status = {
      type: result.runId !== null ? 'started' : observed.ownerSettled ? 'startedSettled' : 'startedUnobserved',
      result,
    };
  } else if (observed.kind === 'legacySettled') {
    status = {
      type: 'legacyStartedSettled',
      result: new StartResponse(request.conversationId, request.requestId, observed.turnId, null, true, observed.outcome),
    };
  } else if (observed.kind === 'legacyObservedCandidate') {
    let retained;
    try {
      retained = sessions.tasks().findTurnReceipt(request.conversationId, observed.turnId);
    } catch {
      throw new GuardedError('RecoveryRequired');
    }
    status = retained !== null ? {
      type: 'legacyStartedObserved',
      result: new StartResponse(request.conversationId, request.requestId, observed.turnId, retained.runId(), true, observed.outcome),
    } : {
      type: 'unconfirmed',
      detail: SqlImmediateDiagnostic.forOperation(request.requestId, observed.fence, 'context-start-status', 'context_start_admission_intent_unconfirmed'),
    };
  } else {
    status = { type: 'unconfirmed', detail: observed.detail };
  }
  return {
    schemaVersion: 1,
    intent: request,
    expectedEpoch,
    status,
  };
}
export const agentStartContextSubmissionGuarded = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: Request, epoch: string) => startGuarded(store, models, sessions, request, epoch);

export async function startGuarded(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: Request, expectedEpoch: string): Promise<StartResponse> {
  const database = store.sharedAgentConnection();
  if (!sessions.ownsData(database))
    throw new GuardedError('RecoveryRequired');
  try {
    await database.checkCatalogEpoch(request.requestId, expectedEpoch, 'context-start-epoch');
  } catch (cause) {
    throw cause instanceof SqlImmediateFailure ? new GuardedError('Storage', cause) : new GuardedError('RecoveryRequired');
  }
  try {
    return await start(store, models, sessions, request);
  } catch (cause) {
    if (!(cause instanceof Error))
      throw cause;
    throw guardedStartError(cause);
  }
}

export function guardedStartError(error: Error): GuardedError {
  if (error.kind !== 'QueueAdmissionUnknown') {
    return new GuardedError('Context', error);
  }
  const fields = error.detail;
  if (typeof fields !== 'object' || fields === null || !('request_id' in fields) || typeof fields.request_id !== 'string'
    || !('phase' in fields) || typeof fields.phase !== 'string' || !('safe_cause' in fields) || typeof fields.safe_cause !== 'string'
    || !('sqlite_code' in fields) || fields.sqlite_code !== null && typeof fields.sqlite_code !== 'string'
    || !('sqlite_extended_code' in fields) || fields.sqlite_extended_code !== null && (typeof fields.sqlite_extended_code !== 'number' || !Number.isSafeInteger(fields.sqlite_extended_code))) {
    throw error;
  }
  const detail = SqlImmediateDiagnostic.forOperation(fields.request_id, undefined, fields.phase, fields.safe_cause);
  detail.sqliteCode = fields.sqlite_code;
  detail.sqliteExtendedCode = fields.sqlite_extended_code;
  return new GuardedError('Storage', new SqlImmediateFailure('Unknown', detail));
}
export const agentStartContextSubmission = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: Request) => start(store, models, sessions, request);

export interface StartTransportOptions {
  readonly startContinuationTurn?: GoalContinuationStarter;
  readonly isGoalContinuationTurn?: boolean;
  readonly goalContinuationCoordinator?: GoalContinuationCoordinator;
}

export async function start(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: Request): Promise<StartResponse> {
  return startInternal(store, models, sessions, request, false);
}

async function startInternal(
  store: AppStore,
  models: AgentModelResolver,
  sessions: AgentSessionService,
  request: Request,
  isGoalContinuationTurn: boolean,
): Promise<StartResponse> {
  if (!sessions.ownsData(store.sharedAgentConnection())) {
    throw new Error('Unavailable');
  }
  const record = await restore(store, { conversationId: request.conversationId, requestId: request.requestId });
  if (record.context_snapshot_id !== request.contextSnapshotId) {
    throw new Error('ConfirmationMismatch');
  }
  let profile;
  let model;
  let transport;
  try {
    profile = executionProfileForHost(record.input.model, executionModeForModel(record.input.model, record.input.reasoningEffort), 'General').withSubmissionCompaction(record.input);
    model = await models.prepare('General', {
      providerId: record.input.model.providerId,
      modelId: record.input.model.modelId,
      reasoningEffort: record.input.reasoningEffort,
      serviceTier: record.input.serviceTier,
    });
    profile = profile.withPreparedModelLimits(model);
    transport = await profile.transportWithModelHistory(store, record, model, models, 'General');
  } catch {
    throw new Error('ModelUnavailable');
  }
  return startTransport(store, models, sessions, request, record, profile, transport, {
    isGoalContinuationTurn,
    startContinuationTurn: async ({ previousRecord, prompt }) => {
      const nextRequestId = randomUUID();
      const nextInput: SubmissionInput = {
        ...structuredClone(previousRecord.input),
        text: prompt,
        userInput: [],
      };
      const nextRecord = await SqliteSubmissionStore.forApp(store).put(
        previousRecord.conversation_id,
        nextRequestId,
        nextInput,
      );
      await startInternal(
        store,
        models,
        sessions,
        {
          conversationId: nextRecord.conversation_id,
          requestId: nextRecord.request_id,
          contextSnapshotId: nextRecord.context_snapshot_id,
          queue: null,
          resumeQueue: false,
        },
        true,
      );
    },
  });
}
/** The turn over the transport the application prepared. Tests supply their own transport here. */
export async function startTransport(
  store: AppStore,
  models: AgentModelResolver,
  sessions: AgentSessionService,
  request: Request,
  record: SubmissionRecord,
  profile: AgentExecutionProfile,
  transport: ModelTransport,
  options?: StartTransportOptions,
): Promise<StartResponse> {
  await using mcp = await mcpRuntimeForConversation(store, sessions, record.conversation_id, transport.supportsNamespaceTools());
  let tools = mcp === null ? OwnedToolRegistration.new([], new RejectingToolExecutor()) : OwnedToolRegistration.new(mcp.definitions(), mcp);
  try {
    tools = await applicationRegistration(store, record, tools);
  } catch {
    throw new Error('Unavailable');
  }
  // No host tools and no hooks: the general kind adds only what every kind shares.
  const kind: SessionKind = {
    host: 'General',
    instructions: GENERAL,
    executionTools: false,
    hooks: false,
    goalModeAllowedByDefault: true,
  };
  const startContinuationTurn: GoalContinuationStarter =
    options?.startContinuationTurn ??
    (async ({ previousRecord, prompt }) => {
      const nextRequestId = randomUUID();
      const nextInput: SubmissionInput = {
        ...structuredClone(previousRecord.input),
        text: prompt,
        userInput: [],
      };
      const nextRecord = await SqliteSubmissionStore.forApp(store).put(
        previousRecord.conversation_id,
        nextRequestId,
        nextInput,
      );
      await startTransport(
        store,
        models,
        sessions,
        {
          conversationId: nextRecord.conversation_id,
          requestId: nextRecord.request_id,
          contextSnapshotId: nextRecord.context_snapshot_id,
          queue: null,
          resumeQueue: false,
        },
        nextRecord,
        profile.clone(),
        transport,
        {
          isGoalContinuationTurn: true,
          ...(options?.goalContinuationCoordinator !== undefined
            ? { goalContinuationCoordinator: options.goalContinuationCoordinator }
            : {}),
        },
      );
    });
  const failed = (phase: SessionStartFailure) => new Error(phase === 'hooks' ? 'ModelUnavailable' : 'Unavailable');
  await admitQueue(store, record, request.queue, request.resumeQueue);
  let admitted;
  try {
    admitted = await startPrepared(store, models, sessions, kind, {
      record,
      profile,
      transport,
      mcp,
      tools,
      startContinuationTurn,
      isGoalContinuationTurn: options?.isGoalContinuationTurn === true,
      ...(options?.goalContinuationCoordinator !== undefined
        ? { goalContinuationCoordinator: options.goalContinuationCoordinator }
        : {}),
    }, execution => execution.startWithSteering(sessions, SqliteSubmissionStore.forApp(store), request.conversationId, request.requestId, new SqliteSteeringStore(store.sharedAgentConnection())), failed);
  } catch (cause) {
    if (!(cause instanceof Error))
      throw cause;
    throw new Error('Unavailable');
  }
  let response;
  try {
    response = StartResponse.fromAdmission(request.conversationId, request.requestId, admitted).withRetainedOwner(sessions.tasks());
  } catch {
    throw new Error('Unavailable');
  }
  if (response.alreadyStarted && response.runId === null) {
    let settled;
    try {
      settled = await store.sharedAgentConnection().inspectContextStart(request);
    } catch {
      throw new Error('Unavailable');
    }
    if (settled.kind !== 'started' || !settled.ownerSettled || settled.turnId !== response.turnId) {
      throw new Error('TaskObservationUnavailable');
    }
  }
  return response;
}

async function admitQueue(store: AppStore, record: import('@research-assistant/agent-core/submission').SubmissionRecord, confirmation: Confirmation | null, resume: boolean): Promise<void> {
  const guard = await store.connection();
  try {
    await admitManaged(guard, record, confirmation, resume);
  } finally {
    await guard.close();
  }
}
