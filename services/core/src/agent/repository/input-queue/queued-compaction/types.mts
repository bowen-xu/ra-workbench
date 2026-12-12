// Original queued_compaction/types.rs, c54f796: bounded request identity, canonical request hash and exact stored commands.
import { createHash } from 'node:crypto';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../../../../storage/app-store.mts';
import type { FrozenWorkspaceModel, WorkspaceSubmissionRequest } from '../../../workspace-submission.mts';
import type { QueuePreviewRetirement } from '../../../../data-interface/sql-immediate/preview-cancel/types.mts';
import type { ConfirmedWorkspace } from '../../execution-workspaces.mts';
import { refusal } from '../queued-compaction.mts';

export interface PrepareIntent {
  readonly conversationId: string;
  readonly resourceId: string;
  readonly inputId: string;
  readonly requestId: string;
  readonly expectedQueueRevision: bigint;
  readonly expectedRevision: bigint;
  readonly previousRequestId: string | null;
  readonly requestJson: JsonValue;
}

export interface PrepareSource {
  readonly store: AppStore;
  readonly request: WorkspaceSubmissionRequest;
  readonly model: FrozenWorkspaceModel;
  readonly confirmed: ConfirmedWorkspace;
}

export interface ReadIntent {
  readonly conversationId: string;
  readonly resourceId: string;
  readonly inputId: string;
  readonly requestId: string | null;
}

export interface SettleIntent {
  readonly operationId: string;
  readonly conversationId: string;
  readonly resourceId: string;
  readonly inputId: string;
  readonly requestId: string;
  readonly expectedQueueRevision: bigint;
  readonly claimRevision: bigint;
}
const SETTLE_FIELDS = [
  ['operation_id', 'operationId', 'uuid'],
  ['conversation_id', 'conversationId', 'uuid'],
  ['resource_id', 'resourceId', 'uuid'],
  ['input_id', 'inputId', 'uuid'],
  ['request_id', 'requestId', 'uuid'],
  ['expected_queue_revision', 'expectedQueueRevision', 'u64'],
  ['claim_revision', 'claimRevision', 'u64'],
] as const;
/** Same original SettleIntent DTO, with the Rust field spelling at its Serde boundary. */
export const SettleIntentSerde = defineSerde<SettleIntent>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: false,
    fields: Object.fromEntries(SETTLE_FIELDS.map(([wire, , kind]) => [wire, { shape: { kind } }])),
  },
  decode(value) {
    const wire = value as Record<string, unknown>;
    return Object.fromEntries(SETTLE_FIELDS.map(([wireName, field]) => [field, wire[wireName]])) as unknown as SettleIntent;
  },
  encode(value) {
    const typed = value as unknown as Record<string, unknown>;
    return Object.fromEntries(SETTLE_FIELDS.map(([wireName, field]) => [wireName, typed[field]]));
  },
});

export interface QueuedCompactionState {
  readonly record: SubmissionRecord;
  readonly queue: InputQueue;
  readonly claimRevision: bigint;
  readonly expectedRevision: bigint;
  readonly outcome: TurnOutcome | null;
  readonly current: boolean;
  readonly retirement: QueuePreviewRetirement | null;
}
export type QueuedCompactionRead = {
  readonly kind: 'Compact';
  readonly value: QueuedCompactionState;
} | {
  readonly kind: 'Submission';
  readonly record: SubmissionRecord;
  readonly queue: InputQueue;
};

export interface SettleState {
  readonly queue: InputQueue;
  readonly outcome: TurnOutcome;
}

export interface PrepareRecord {
  readonly kind: string;
  readonly conversation_id: string;
  readonly resource_id: string;
  readonly input_id: string;
  readonly request_id: string;
  readonly expected_queue_revision: bigint;
  readonly expected_revision: bigint;
  readonly previous_request_id: string | null;
  readonly request_sha256: string;
}
export const PrepareRecordSerde = defineSerde<PrepareRecord>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    kind: { shape: { kind: 'string' } },
    conversation_id: { shape: { kind: 'uuid' } },
    resource_id: { shape: { kind: 'uuid' } },
    input_id: { shape: { kind: 'uuid' } },
    request_id: { shape: { kind: 'uuid' } },
    expected_queue_revision: { shape: { kind: 'u64' } },
    expected_revision: { shape: { kind: 'u64' } },
    previous_request_id: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    request_sha256: { shape: { kind: 'string' } },
  },
});

export function ids(values: readonly string[]): void {
  if (values.some(isNilUuid))
    throw refusal('InvalidInput');
}

function revision(value: bigint, increment: boolean): void {
  if (value > 9007199254740991n || increment && value === 9007199254740991n) {
    throw refusal('InvalidInput');
  }
}

export function prepareCommand(intent: PrepareIntent): string {
  ids([intent.conversationId, intent.resourceId, intent.inputId, intent.requestId]);
  revision(intent.expectedQueueRevision, true);
  revision(intent.expectedRevision, false);
  if (intent.previousRequestId !== null && (isNilUuid(intent.previousRequestId) || intent.previousRequestId === intent.requestId)) {
    throw refusal('InvalidInput');
  }
  try {
    const bytes = encodeCanonicalJsonValue(intent.requestJson);
    return new TextDecoder().decode(PrepareRecordSerde.encode({
      kind: 'queuedCompactionPrepare:v1',
      conversation_id: intent.conversationId,
      resource_id: intent.resourceId,
      input_id: intent.inputId,
      request_id: intent.requestId,
      expected_queue_revision: intent.expectedQueueRevision,
      expected_revision: intent.expectedRevision,
      previous_request_id: intent.previousRequestId,
      request_sha256: createHash('sha256').update(bytes).digest('hex'),
    }));
  } catch {
    throw refusal('InvalidInput');
  }
}

export function settleCommand(intent: SettleIntent): string {
  ids([
    intent.operationId,
    intent.conversationId,
    intent.resourceId,
    intent.inputId,
    intent.requestId,
  ]);
  revision(intent.expectedQueueRevision, true);
  revision(intent.claimRevision, true);
  try {
    return new TextDecoder().decode(encodeCanonicalJsonValue({
      kind: 'queuedCompactionSettle:v1',
      intent: {
        operation_id: intent.operationId,
        conversation_id: intent.conversationId,
        resource_id: intent.resourceId,
        input_id: intent.inputId,
        request_id: intent.requestId,
        expected_queue_revision: intent.expectedQueueRevision,
        claim_revision: intent.claimRevision,
      },
    }));
  } catch {
    throw refusal('InvalidInput');
  }
}
