// Original agent/reading_submission/prepare_status.rs, c54f796: status reads never authorize execution.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../../storage/index.mts';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import { unmanaged } from '../../data-interface/sql-immediate/kernel.mts';
import { CatalogMutationProofDto, CatalogMutationProofDtoSerde } from '../catalog-commands.mts';
import type { SettledPreparation } from '../session-kinds.mts';
import { Error, Preview, PrepareRequestSerde, PreviewSerde, storageError, PREPARE_FAMILY, preparationFailure, preparationOf, readPrepared, requirePreparation, type PreparedReceipt, type PrepareRequest } from '../kind-submission.mts';

export type Status = {
  type: 'committed';
  proof: CatalogMutationProofDto;
  result: Preview;
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export interface Response {
  schemaVersion: number;
  intent: PrepareRequest;
  status: Status;
}
export const ResponseSerde = defineSerde<Response>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('submission preparation status is serialize-only');
  },
  write(value) {
    const response = value as Response;
    const status: JsonValue = response.status.type === 'committed'
      ? {
        type: 'committed',
        proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(response.status.proof)),
        result: decodeJsonValue(PreviewSerde.encode(response.status.result)),
      } : {
      type: 'unconfirmed',
      detail: {
        operationId: response.status.detail.operationId,
        epoch: response.status.detail.epoch,
        sqlFence: response.status.detail.sqlFence,
        phase: response.status.detail.phase,
        safeCause: response.status.detail.safeCause,
        sqliteCode: response.status.detail.sqliteCode,
        sqliteExtendedCode: response.status.detail.sqliteExtendedCode,
      },
    };
    return {
      schemaVersion: response.schemaVersion,
      intent: decodeJsonValue(PrepareRequestSerde.encode(response.intent)),
      status,
    };
  },
});

export function committed(request: PrepareRequest, record: SubmissionRecord, receipt: PreparedReceipt): Response {
  const result = Preview.fromRecord(record, {
    conversationId: request.conversationId,
    requestId: request.requestId,
    binding: structuredClone(request.binding),
    scope: structuredClone(request.scope),
  });
  const proof = CatalogMutationProofDto.new({
    operation_id: receipt.operationId,
    conversation_id: request.conversationId,
    epoch: receipt.epoch,
    sql_fence: receipt.sqlFence,
    replayed: receipt.replayed,
  }, PREPARE_FAMILY);
  return {
    schemaVersion: 1,
    intent: request,
    status: {
      type: 'committed',
      proof,
      result,
    },
  };
}
const unconfirmed = (request: PrepareRequest, settled: {
  readonly epoch: string | null;
  readonly sqlFence: string | null;
}, cause: string): Response => ({
  schemaVersion: 1,
  intent: request,
  status: {
    type: 'unconfirmed',
    detail: new SqlImmediateDiagnostic(request.requestId, settled.epoch, settled.sqlFence, 'submission-prepare-status', cause),
  },
});
/** Whether the data owner refused because it is blocked; status never repairs it. */
function ownerBlocked(cause: unknown): boolean {
  for (let current = cause; current !== null && typeof current === 'object'; current = (current as {
    cause?: unknown;
  }).cause) {
    if ('code' in current && (current as {
      code?: unknown;
    }).code === 'data_recovery_required') {
      return true;
    }
  }
  return false;
}
export const agentReadSubmissionPrepareStatus = (store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> => readWithEpoch(store, request, expectedEpoch);
/** What the package that provides the conversation's kind settled for a request. The
 * operation only reads, so a blocked owner is reported, not repaired; without a receipt
 * the preparation is unconfirmed. The proof and the record are Core's own. */
export async function readWithEpoch(store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> {
  const { kind, providers } = await requirePreparation(store, request);
  if (!store.sharedAgentConnection().logged()) {
    throw storageError(unmanaged(request.requestId));
  }
  let settled: SettledPreparation;
  try {
    settled = await providers.lookup(kind, preparationOf(request, expectedEpoch));
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure)
      throw storageError(cause);
    if (ownerBlocked(cause)) {
      return unconfirmed(request, { epoch: null, sqlFence: null }, 'owner_blocked_receipt_unconfirmed');
    }
    throw preparationFailure(request, cause);
  }
  if (!settled.receipt) {
    return unconfirmed(request, settled, 'submission_prepare_worker_unconfirmed');
  }
  const record = await readPrepared(store, request);
  return committed(request, record, {
    operationId: request.requestId,
    epoch: settled.epoch,
    sqlFence: BigInt(settled.sqlFence),
    replayed: true,
  });
}
