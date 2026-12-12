// Original preview_prepare/types.rs, c54f796: exact frozen command and typed fingerprint.
import { createHash } from 'node:crypto';
import { CatalogError } from '@research-assistant/agent-core/conversation';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../../../storage/app-store.mts';
import type { FrozenWorkspaceModel, WorkspaceSubmissionRequest } from '../../../workspace-submission.mts';
import { SqlMutationError } from '../../../../data-interface/sql-immediate/types.mts';
import type { ConfirmedWorkspace } from '../../execution-workspaces.mts';

export interface QueuePreviewPrepareIntent {
  readonly conversationId: string;
  readonly resourceId: string;
  readonly inputId: string;
  readonly requestId: string;
  readonly expectedQueueRevision: bigint;
  readonly requestJson: JsonValue;
}

export interface QueuePreviewPrepareSource {
  readonly store: AppStore;
  readonly request: WorkspaceSubmissionRequest;
  readonly model: FrozenWorkspaceModel;
  readonly confirmed: ConfirmedWorkspace;
}

export interface QueuePreviewPrepared {
  readonly record: SubmissionRecord;
  readonly queue: InputQueue;
}

export interface FrozenCommand {
  readonly kind: string;
  readonly conversation_id: string;
  readonly resource_id: string;
  readonly input_id: string;
  readonly request_id: string;
  readonly expected_queue_revision: bigint;
  readonly request_sha256: string;
}
const serde = defineSerde<FrozenCommand>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    kind: { shape: { kind: 'string' } },
    conversation_id: { shape: { kind: 'uuid' } },
    resource_id: { shape: { kind: 'uuid' } },
    input_id: { shape: { kind: 'uuid' } },
    request_id: { shape: { kind: 'uuid' } },
    expected_queue_revision: { shape: { kind: 'u64' } },
    request_sha256: { shape: { kind: 'string' } },
  },
});
const failure = (code: CatalogError['code']) => new SqlMutationError('Domain', new CatalogError(code));
export const FrozenPrepareCommand = {
  decode(encoded: string): FrozenCommand {
    let value;
    try {
      value = serde.decode(Buffer.from(encoded));
    } catch {
      throw failure('Corrupt');
    }
    if (value.kind !== 'queuePreviewPrepare:v1' || [value.conversation_id, value.resource_id, value.input_id, value.request_id].some(isNilUuid) || value.expected_queue_revision >= 9007199254740991n || !/^[0-9a-f]{64}$/u.test(value.request_sha256) || new TextDecoder().decode(serde.encode(value)) !== encoded) {
      throw failure('Corrupt');
    }
    return value;
  },
};

export function commandFingerprint(encoded: string): Uint8Array {
  return createHash('sha256').update(`agent.queue.preview.prepare:1:${encoded}`).digest();
}

export function command(intent: QueuePreviewPrepareIntent): string {
  if ([intent.conversationId, intent.resourceId, intent.inputId, intent.requestId].some(isNilUuid) || intent.expectedQueueRevision >= 9007199254740991n || intent.requestJson === null || Array.isArray(intent.requestJson) || typeof intent.requestJson !== 'object') {
    throw failure('InvalidInput');
  }
  try {
    const request_sha256 = createHash('sha256').update(encodeCanonicalJsonValue(intent.requestJson)).digest('hex');
    return new TextDecoder().decode(serde.encode({
      kind: 'queuePreviewPrepare:v1',
      conversation_id: intent.conversationId,
      resource_id: intent.resourceId,
      input_id: intent.inputId,
      request_id: intent.requestId,
      expected_queue_revision: intent.expectedQueueRevision,
      request_sha256,
    }));
  } catch (error) {
    if (error instanceof SqlMutationError)
      throw error;
    throw failure('InvalidInput');
  }
}
