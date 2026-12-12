import { diagnosticValue } from '../workspace-submission-commands/prepare-status.mts';
// Original compaction_commands/preparation.rs, c54f796. Preparation freezes and rechecks the exact source revision.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/index.mts';
import { OwnedTask } from '../../runtime-plugins/native/owned-task.mts';
import type { WorkspacePrepareStatus } from '../../data-interface/index.mts';
import type { AgentModelResolver } from '../model.mts';
import { PrepareRequestSerde, SubmissionPreview, SubmissionPreviewSerde, PreviewError, statusValue, intoSubmissionRequest, type PrepareRequest, type PrepareStatus, type PrepareCommandError, type RestoreRequest } from '../workspace-submission-commands.mts';
import { CatalogMutationProofDtoSerde } from '../catalog-commands.mts';
import { WorkspaceSubmissionError, readCompactionRevisionIn, type PreparedWorkspaceCompaction, type WorkspaceSubmissionService } from '../workspace-submission.mts';
import { CompactionCommandError, type StartRequest } from '../compaction-commands.mts';
import { preparationFailure, preparationIntent, storageFailure } from '../workspace-submission-commands/prepare-status.mts';
import { SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';

export interface Prepare {
  request: PrepareRequest;
  expectedRevision: bigint;
}
export const PrepareSerde = defineSerde<Prepare>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    request: { shape: { kind: 'ref', resolve: () => PrepareRequestSerde.shape } },
    expectedRevision: { shape: { kind: 'u64' } },
  },
});

export class Preview {
  constructor(readonly preview: SubmissionPreview, readonly expectedRevision: bigint) { }
  static fromPrepared(value: PreparedWorkspaceCompaction, workspaceResource: string): Preview {
    return new Preview(SubmissionPreview.fromPrepared(value.submission, workspaceResource), value.expectedRevision);
  }
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    preview: { shape: { kind: 'ref', resolve: () => SubmissionPreviewSerde.shape } },
    expectedRevision: { shape: { kind: 'u64' } },
  },
});

export async function prepare(service: WorkspaceSubmissionService, models: AgentModelResolver, input: Prepare): Promise<Preview> {
  const request = input.request, workspaceResource = request.context.resourceId;
  let record;
  try {
    record = await service.preparePreview(models, intoSubmissionRequest(request), input.expectedRevision);
  } catch (cause) {
    if (!(cause instanceof WorkspaceSubmissionError))
      throw cause;
    throw preparationFailure(request, cause);
  }
  return new Preview(SubmissionPreview.fromRecord(record, workspaceResource), input.expectedRevision);
}

export async function restore(service: WorkspaceSubmissionService, models: AgentModelResolver, request: RestoreRequest): Promise<Preview> {
  let value;
  try {
    value = await service.restoreCompaction(models, {
      conversation_id: request.conversationId,
      request_id: request.requestId,
      resource_id: request.resourceId,
    });
  } catch (cause) {
    if (!(cause instanceof WorkspaceSubmissionError))
      throw cause;
    throw PreviewError.from(cause);
  }
  return Preview.fromPrepared(value, request.resourceId);
}
export const agentPrepareWorkspaceCompaction = (service: WorkspaceSubmissionService, models: AgentModelResolver, request: PrepareRequest, expectedRevision: bigint) => prepare(service, models, { request, expectedRevision });

export class PrepareStatusResponse {
  readonly schemaVersion = 1;
  constructor(readonly intent: Prepare, readonly status: PrepareStatus<Preview>) { }
  static fromStatus(input: Prepare, value: WorkspacePrepareStatus): PrepareStatusResponse {
    const status = statusValue(input.request, value, record => new Preview(SubmissionPreview.fromRecord(record, input.request.context.resourceId), input.expectedRevision));
    return new PrepareStatusResponse(input, status);
  }
}
export const PrepareStatusResponseSerde = defineSerde<PrepareStatusResponse>({
  kind: 'custom',
  read() {
    throw new Error('compaction prepare status is serialize-only');
  },
  write(value) {
    const v = value as PrepareStatusResponse, saved = v.status;
    const status = saved.type === 'committed' ? {
      type: 'committed',
      proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(saved.proof)),
      result: decodeJsonValue(PreviewSerde.encode(saved.result)),
    } : saved.type === 'notFound' ? { type: 'notFound' } : { type: 'unconfirmed', detail: diagnosticValue(saved.detail) };
    return {
      schemaVersion: 1n,
      intent: decodeJsonValue(PrepareSerde.encode(v.intent)),
      status,
    };
  },
});

export async function prepareStatus(service: WorkspaceSubmissionService, input: Prepare): Promise<PrepareStatusResponse> {
  let value;
  try {
    value = await service.readPrepareStatus(preparationIntent(input.request, input.expectedRevision));
  } catch (cause) {
    if (!(cause instanceof SqlImmediateFailure))
      throw cause;
    throw storageFailure(input.request, cause);
  }
  return PrepareStatusResponse.fromStatus(input, value);
}
export const agentReadWorkspaceCompactionPrepareStatus = (service: WorkspaceSubmissionService, request: PrepareRequest, expectedRevision: bigint) => prepareStatus(service, { request, expectedRevision });
export const agentRestoreWorkspaceCompaction = restore;

export async function validateFrozenFence(store: AppStore, request: StartRequest): Promise<void> {
  const worker = new OwnedTask(async () => {
    let db;
    try {
      db = await store.connection();
    } catch {
      return { ok: false as const, error: new CompactionCommandError('HostUnavailable') };
    }
    try {
      let saved;
      try {
        saved = await readCompactionRevisionIn(db.raw, request.conversationId, request.requestId);
      } catch {
        return { ok: false as const, error: new CompactionCommandError('HostUnavailable') };
      }
      return saved !== null && saved !== request.expectedRevision ? { ok: false as const, error: new CompactionCommandError('ConfirmationMismatch') } : { ok: true as const };
    } finally {
      await db.close();
    }
  });
  let result;
  try {
    result = await worker.take();
  } catch {
    throw new CompactionCommandError('HostUnavailable');
  }
  if (!result.ok)
    throw result.error;
}
