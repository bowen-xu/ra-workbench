import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { NativeHostErrorSerde } from '../../runtime-plugins/native/diagnostics.mts';
// Original workspace_commands/prepare_status.rs: bounded facts without credentials.
import { defineSerde, writeShape, type Serde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { CatalogMutationProofDto, CatalogMutationProofDtoSerde } from '../catalog-commands.mts';
import { WorkspacePrepareIntent, WORKSPACE_PREPARE_FAMILY, type WorkspacePrepareStatus } from '../../data-interface/sql-immediate/workspace-prepare/types.mts';
import { SqlImmediateFailure, SqlImmediateFailureSerde, SqlImmediateDiagnosticSerde, type SqlImmediateDiagnostic } from '../../data-interface/sql-immediate/types.mts';
import { WorkspaceStorageError, WorkspaceNativeError, type WorkspaceSubmissionError, type WorkspaceSubmissionService, type WorkspaceSourceDiagnostic } from '../workspace-submission.mts';
import { sourceValue, WorkspaceSourceDiagnosticSerde } from '../workspace-submission/diagnostics.mts';
import { PreviewError, SubmissionPreview, SubmissionPreviewSerde, type PrepareRequest, PrepareRequestSerde } from '../workspace-submission-commands.mts';

export interface PrepareStorageFailure {
  conversationId: string;
  resourceId: string;
  requestId: string;
  operationId: string;
  cause: SqlImmediateFailure;
  source: WorkspaceSourceDiagnostic | null;
}

export class PrepareCommandError extends Error {
  constructor(readonly kind: 'Native' | 'Preparation' | 'Storage', readonly original: WorkspaceNativeError | PreviewError | PrepareStorageFailure, readonly identities: {
    conversationId: string;
    resourceId: string;
    operationId: string;
  } | null = null) {
    super(kind, { cause: original });
  }
  toJSON(): JsonValue {
    if (this.kind === 'Native') {
      return { ...(this.original as WorkspaceNativeError).toJSON(), ...this.identities };
    }
    if (this.kind === 'Preparation') {
      return (this.original as PreviewError).toJSON();
    }
    const value = this.original as PrepareStorageFailure;
    return {
      code: 'storage',
      reason: {
        conversationId: value.conversationId,
        resourceId: value.resourceId,
        requestId: value.requestId,
        operationId: value.operationId,
        ...value.cause.toJSON(),
        ...(value.source === null ? {} : { source: sourceValue(value.source) }),
      },
    };
  }
}
// Serialize the original existing diagnostic owner, retaining Option omission and safe nested causes.
export const PrepareCommandErrorSerde = defineSerde<PrepareCommandError>({
  kind: 'custom',
  read() {
    throw new Error('prepare command error is serialize-only');
  },
  write(value) {
    const error = value as PrepareCommandError;
    if (error.kind === 'Storage') {
      const { cause, source, ...identities } = error.original as PrepareStorageFailure;
      const failure = writeShape(SqlImmediateFailureSerde.shape, cause);
      if (!isJsonObject(failure))
        throw new TypeError('SQL failure object required');
      return {
        code: 'storage',
        reason: {
          ...identities,
          ...failure,
          ...(source === null ? {} : { source: writeShape(WorkspaceSourceDiagnosticSerde.shape, source) }),
        },
      };
    }
    if (error.kind === 'Native') {
      const original = error.original as WorkspaceNativeError;
      const native = writeShape(NativeHostErrorSerde.shape, original.original);
      if (!isJsonObject(native))
        throw new TypeError('Native error object required');
      return { ...native, ...error.identities };
    }
    return error.toJSON();
  },
});
export const preparationIntent = (request: PrepareRequest, compactRevision: bigint | null): WorkspacePrepareIntent => new WorkspacePrepareIntent(request, compactRevision);

export function preparationFailure(request: PrepareRequest, cause: WorkspaceSubmissionError): PrepareCommandError {
  if (cause.kind === 'Native') {
    return new PrepareCommandError('Native', cause.original as WorkspaceNativeError, {
      conversationId: request.conversationId,
      resourceId: request.context.resourceId,
      operationId: request.requestId,
    });
  }
  if (cause.kind === 'Storage') {
    const [failure, source] = (cause.original as WorkspaceStorageError).intoParts();
    return storageFailureWithSource(request, failure, source);
  }
  return new PrepareCommandError('Preparation', PreviewError.from(cause));
}
export const storageFailure = (request: PrepareRequest, cause: SqlImmediateFailure): PrepareCommandError => storageFailureWithSource(request, cause, null);

function storageFailureWithSource(request: PrepareRequest, cause: SqlImmediateFailure, source: WorkspaceSourceDiagnostic | null): PrepareCommandError {
  return new PrepareCommandError('Storage', {
    conversationId: request.conversationId,
    resourceId: request.context.resourceId,
    requestId: request.requestId,
    operationId: request.requestId,
    cause,
    source,
  });
}
export type PrepareStatus<T> = {
  type: 'committed';
  proof: CatalogMutationProofDto;
  result: T;
} | {
  type: 'notFound';
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export function statusValue<T>(request: PrepareRequest, value: WorkspacePrepareStatus, encode: (record: SubmissionRecord) => T): PrepareStatus<T> {
  switch (value.kind) {
    case 'committed': return {
      type: 'committed',
      proof: CatalogMutationProofDto.new({
        operation_id: value.receipt.operationId,
        conversation_id: request.conversationId,
        epoch: value.receipt.epoch,
        sql_fence: value.receipt.sqlFence.position,
        replayed: value.receipt.replayed,
      }, WORKSPACE_PREPARE_FAMILY),
      result: encode(value.record),
    };
    case 'notFound': return { type: 'notFound' };
    case 'unconfirmed': return { type: 'unconfirmed', detail: value.detail };
  }
}

export interface PrepareStatusResponse {
  schemaVersion: number;
  intent: PrepareRequest;
  status: PrepareStatus<SubmissionPreview>;
}
export const PrepareStatusResponseSerde = defineSerde<PrepareStatusResponse>({
  kind: 'custom',
  read() {
    throw new Error('prepare status is serialize-only');
  },
  write(value) {
    const response = value as PrepareStatusResponse, status = response.status;
    return {
      schemaVersion: writeShape({ kind: 'u8' }, response.schemaVersion),
      intent: decodeJsonValue(PrepareRequestSerde.encode(response.intent)),
      status: status.type === 'committed' ? {
        type: status.type,
        proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(status.proof)),
        result: decodeJsonValue(SubmissionPreviewSerde.encode(status.result)),
      } : status.type === 'unconfirmed' ? { type: status.type, detail: diagnosticValue(status.detail) } : { type: status.type },
    };
  },
});

export async function prepareStatus(service: WorkspaceSubmissionService, request: PrepareRequest): Promise<PrepareStatusResponse> {
  let value;
  try {
    value = await service.readPrepareStatus(preparationIntent(request, null));
  } catch (cause) {
    throw storageFailure(request, cause as SqlImmediateFailure);
  }
  return {
    schemaVersion: 1,
    intent: request,
    status: statusValue(request, value, record => SubmissionPreview.fromRecord(record, request.context.resourceId)),
  };
}

export function diagnosticValue(value: SqlImmediateDiagnostic): JsonValue {
  return writeShape(SqlImmediateDiagnosticSerde.shape, value);
}
