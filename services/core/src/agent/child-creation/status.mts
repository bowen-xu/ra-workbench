import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original child_creation/status.rs, c54f796: status consumes only the parent's recorded versioned intent.
import { defineSerde, normalizeUuid } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { ArchiveConversation } from '@research-assistant/agent-core/conversation';
import type { FailureCategory } from '@research-assistant/agent-core/protocol';
import { uuidV5, rawUuidBytes } from '../../data-interface/operation-identity.mts';
import { ArchiveCommandError, ArchiveStatusResponse, CatalogCommandError, CreateBoundCommandError, CreateBoundStatusResponse, CatalogMutationStatusResponseSerde } from '../catalog-commands.mts';
import type { SqliteConversationCatalog } from '../repository/catalog.mts';
import type { AgentSessionService } from '../service.mts';
import { SessionCommandError } from '../session-commands.mts';
import { Host, intent, noteToolChildId, sourceToolChildId, workspaceToolChildId } from '../child-creation.mts';

export interface Request {
  schemaVersion: number;
  conversationId: string;
  turnId: string;
  callId: string;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    callId: { shape: { kind: 'uuid' } },
  },
});

export class ErrorKind extends globalThis.Error {
  constructor(readonly kind: 'InvalidInput' | 'Active' | 'IntentUnavailable' | 'IdentityMismatch' | 'Session' | 'Catalog' | 'Creation' | 'Submission' | 'Archive', readonly reason: SessionCommandError | CatalogCommandError | CreateBoundCommandError | ArchiveCommandError | null = null) {
    super(kind);
  }
  toJSON(): Record<string, JsonValue> {
    return {
      code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1),
      ...(this.reason === null ? {} : { reason: this.reason.toJSON() }),
    };
  }
}

export class Error extends globalThis.Error {
  constructor(readonly conversationId: string, readonly turnId: string, readonly callId: string, readonly kind: ErrorKind) {
    super(kind.message);
    this.name = 'ChildCreationStatusError';
  }
  toJSON(): JsonValue {
    return {
      conversationId: this.conversationId,
      turnId: this.turnId,
      callId: this.callId,
      ...this.kind.toJSON(),
    };
  }
}

export interface SubmissionRecordIdentity {
  turnId: string;
  contextSnapshotId: string;
}

export interface SubmissionSnapshot {
  requestId: string;
  epoch: string;
  record: SubmissionRecordIdentity | null;
}

export interface Response {
  schemaVersion: number;
  conversationId: string;
  turnId: string;
  callId: string;
  watermark: bigint;
  creation: CreateBoundStatusResponse;
  submission: SubmissionSnapshot | null;
  cleanup: ArchiveStatusResponse | null;
}
export const ResponseSerde = defineSerde<Response>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    callId: { shape: { kind: 'uuid' } },
    watermark: { shape: { kind: 'u64' } },
    creation: { shape: CatalogMutationStatusResponseSerde.shape },
    submission: {
      shape: {
        kind: 'option',
        item: {
          kind: 'struct',
          denyUnknown: false,
          fields: {
            requestId: { shape: { kind: 'uuid' } },
            epoch: { shape: { kind: 'uuid' } },
            record: {
              shape: {
                kind: 'option',
                item: {
                  kind: 'struct',
                  denyUnknown: false,
                  fields: { turnId: { shape: { kind: 'uuid' } }, contextSnapshotId: { shape: { kind: 'uuid' } } },
                },
              },
            },
          },
        },
      },
      skipNone: true,
    },
    cleanup: {
      shape: { kind: 'option', item: CatalogMutationStatusResponseSerde.shape },
      skipNone: true,
    },
  },
});

export function cleanupIntent(failure: readonly [string, FailureCategory] | null, child: string): ArchiveConversation | null {
  if (failure === null || failure[1] !== 'recovery' || !failure[0].startsWith('tool_outcome_unknown: ')) {
    return null;
  }
  let parsed;
  try {
    parsed = decodeJsonValue(Buffer.from(failure[0].slice('tool_outcome_unknown: '.length)));
  } catch {
    return null;
  }
  const value = isJsonObject(parsed) ? parsed : {};
  let result;
  try {
    if (typeof value.resultId !== 'string')
      return null;
    result = normalizeUuid(value.resultId);
  } catch {
    return null;
  }
  if (!Object.hasOwn(value, 'childArchiveIntentVersion') || result !== child) {
    return null;
  }
  function invalid(): never {
    throw new ErrorKind('IdentityMismatch');
  }
  if (typeof value.childArchiveIntentVersion !== 'bigint' || value.childArchiveIntentVersion !== 1n) {
    invalid();
  }
  const uuid = (value: JsonValue | undefined): string => {
    try {
      if (typeof value !== 'string')
        return invalid();
      const id = normalizeUuid(value);
      if (isNilUuid(id))
        return invalid();
      return id;
    } catch {
      return invalid();
    }
  };
  const request = uuid(value.requestId);
  const operation = uuid(value.childArchiveOperationId);
  const watermark = value.childArchiveExpectedWatermark;
  if (typeof watermark !== 'bigint' || watermark < 0n || watermark > 9007199254740991n) {
    invalid();
  }
  if (operation !== uuidV5(child, Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'), rawUuidBytes(request)]))) {
    invalid();
  }
  return {
    operation_id: operation,
    id: child,
    archived: true,
    expected_watermark: watermark,
  };
}

export async function execute(sessions: AgentSessionService, catalog: SqliteConversationCatalog, request: Request): Promise<Response> {
  try {
    return await executeInner(sessions, catalog, request);
  } catch (kind) {
    if (!(kind instanceof ErrorKind))
      throw kind;
    throw new Error(request.conversationId, request.turnId, request.callId, kind);
  }
}

async function executeInner(sessions: AgentSessionService, catalog: SqliteConversationCatalog, request: Request): Promise<Response> {
  if (request.schemaVersion !== 1 || [request.conversationId, request.turnId, request.callId].some(isNilUuid)) {
    throw new ErrorKind('InvalidInput');
  }
  const parent = request.conversationId;
  // Never open(): inspection cannot recover or interrupt the parent turn.
  let history;
  try {
    history = await sessions.readProjection(parent);
  } catch (cause) {
    throw new ErrorKind('Session', SessionCommandError.from(cause));
  }
  if (history.activeTurn() !== null)
    throw new ErrorKind('Active');
  const turn = history.turn(request.turnId);
  if (turn === undefined || turn.outcome === null) {
    throw new ErrorKind('IntentUnavailable');
  }
  let providerCall: string | null = null;
  for (const item of turn.items.values()) {
    if (item.kind.type === 'toolCall' && item.kind.callId === request.callId && item.kind.namespace === null && item.kind.providerCallId !== null && item.accepted && item.completed && item.kind.name === 'research_spawn_subtask') {
      providerCall = item.kind.providerCallId;
      break;
    }
  }
  if (providerCall === null || [...turn.items.values()].some(item => item.completed && item.kind.type === 'toolResult' && item.kind.callId === request.callId)) {
    throw new ErrorKind('IntentUnavailable');
  }
  const original = turn.childCreationIntents.get(request.callId);
  if (original === undefined)
    throw new ErrorKind('IntentUnavailable');
  const candidates: readonly (readonly [Host, string])[] = original.binding.kind === 'note' || original.binding.kind === 'readingNote'
    ? [[Host.Note, noteToolChildId(request.turnId, providerCall)]]
    : [
      [Host.Workspace, workspaceToolChildId(request.turnId, providerCall)],
      [Host.Source, sourceToolChildId(request.turnId, providerCall)],
    ];
  if (!candidates.some(([host, child]) => ownedValueEqual(original, intent(child, original.binding, host)))) {
    throw new ErrorKind('IdentityMismatch');
  }
  try {
    await catalog.read(parent, original.binding);
  } catch (cause) {
    throw new ErrorKind('Catalog', CatalogCommandError.from(cause));
  }
  let status;
  try {
    status = await catalog.createBoundStatus(original);
  } catch (cause) {
    throw new ErrorKind('Creation', CreateBoundCommandError.from(cause));
  }
  let submission: SubmissionSnapshot | null = null;
  if (status.kind === 'committed') {
    const submissionRequest = turn.childSubmissionRequests.get(request.callId);
    if (submissionRequest !== undefined) {
      try {
        await catalog.read(original.id, original.binding);
      } catch (cause) {
        throw new ErrorKind('Catalog', CatalogCommandError.from(cause));
      }
      let snapshot;
      try {
        snapshot = await catalog.inspectChildSubmission(parent, original.id, submissionRequest, original.binding);
      } catch (cause) {
        throw new ErrorKind('Submission', ArchiveCommandError.from(cause));
      }
      if (status.proof.epoch !== snapshot.epoch) {
        throw new ErrorKind('IdentityMismatch');
      }
      submission = {
        requestId: submissionRequest,
        epoch: snapshot.epoch,
        record: snapshot.record === null ? null : { turnId: snapshot.record[0], contextSnapshotId: snapshot.record[1] },
      };
    }
  }
  let recorded = null;
  if (status.kind === 'committed') {
    try {
      recorded = await catalog.inspectChildCleanup(original.id);
    } catch (cause) {
      throw new ErrorKind('Archive', ArchiveCommandError.from(cause));
    }
  }
  const submissionRequest = turn.childSubmissionRequests.get(request.callId);
  if (recorded !== null && submissionRequest !== undefined && recorded.intent.requestId !== submissionRequest) {
    throw new ErrorKind('IdentityMismatch');
  }
  const diagnostic = cleanupIntent(turn.failure, original.id);
  if (recorded !== null && diagnostic !== null && !ownedValueEqual(recorded.intent.archive, diagnostic)) {
    throw new ErrorKind('IdentityMismatch');
  }
  const originalCleanup: readonly [ArchiveConversation, string | null] | null = recorded !== null ? [recorded.intent.archive, recorded.epoch] : diagnostic === null ? null : [diagnostic, null];
  if (originalCleanup !== null && submissionRequest !== undefined && originalCleanup[0].operation_id !== uuidV5(original.id, Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'), rawUuidBytes(submissionRequest)]))) {
    throw new ErrorKind('IdentityMismatch');
  }
  let cleanup: ArchiveStatusResponse | null = null;
  if (originalCleanup !== null) {
    const [command, expectedEpoch] = originalCleanup;
    try {
      await catalog.read(original.id, original.binding);
    } catch (cause) {
      throw new ErrorKind('Catalog', CatalogCommandError.from(cause));
    }
    let observed;
    try {
      observed = await catalog.archiveStatus(command);
    } catch (cause) {
      throw new ErrorKind('Archive', ArchiveCommandError.from(cause));
    }
    const epoch = observed.kind === 'committed' ? observed.proof.epoch : observed.epoch;
    if (expectedEpoch !== null && expectedEpoch !== epoch) {
      throw new ErrorKind('IdentityMismatch');
    }
    cleanup = ArchiveStatusResponse.new(command.operation_id, command.id, observed, 'agent.conversation.archive');
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    turnId: request.turnId,
    callId: request.callId,
    watermark: history.seq(),
    creation: CreateBoundStatusResponse.new(original.operation_id, original.id, status, 'agent.conversation.create_bound'),
    submission,
    cleanup,
  };
}
export const agentReadChildCreationStatus = (sessions: AgentSessionService, catalog: SqliteConversationCatalog, request: Request): Promise<Response> => execute(sessions, catalog, request);
