// Original queue_contract/status.rs, c54f796: frozen edit fact, never current queue substitution.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { QUEUE_EDIT_FAMILY, QueueEditIntentSerde, type QueueEditIntent, type QueueEditStatus } from '../../data-interface/sql-immediate/queue-edit/types.mts';
import { SqlImmediateDiagnostic, SqlImmediateDiagnosticSerde, type SqlImmediateReceipt } from '../../data-interface/sql-immediate/types.mts';
import { CatalogMutationProofDto, CatalogMutationProofDtoSerde } from '../catalog-commands.mts';
import { state, QueueStateSerde, type QueueState } from '../queue-contract.mts';

export type EditStatus = {
  type: 'committed';
  queue: QueueState;
  proof: CatalogMutationProofDto;
} | {
  type: 'deleted';
  proof: CatalogMutationProofDto;
  detail: SqlImmediateDiagnostic;
} | {
  type: 'notFound';
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export interface EditStatusResponse {
  schemaVersion: number;
  intent: QueueEditIntent;
  status: EditStatus;
}
const detailSerde = defineSerde<SqlImmediateDiagnostic>({
  kind: 'custom',
  read() {
    throw new Error('diagnostic is serialize-only');
  },
  write(value) {
    if (!(value instanceof SqlImmediateDiagnostic)) {
      throw new TypeError('SQL diagnostic required');
    }
    return decodeJsonValue(SqlImmediateDiagnosticSerde.encode(value));
  },
});
const statusSerde = defineSerde<EditStatus>({
  kind: 'enum',
  tag: 'type',
  variants: [
    {
      name: 'committed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          queue: { shape: { kind: 'ref', resolve: () => QueueStateSerde.shape } },
          proof: { shape: { kind: 'ref', resolve: () => CatalogMutationProofDtoSerde.shape } },
        },
      },
    },
    {
      name: 'deleted',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          proof: { shape: { kind: 'ref', resolve: () => CatalogMutationProofDtoSerde.shape } },
          detail: { shape: detailSerde.shape },
        },
      },
    },
    { name: 'notFound', shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {},
      } },
    {
      name: 'unconfirmed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: { detail: { shape: detailSerde.shape } },
      },
    },
  ],
});
export const EditStatusResponseSerde = defineSerde<EditStatusResponse>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: false,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      intent: { shape: { kind: 'ref', resolve: () => QueueEditIntentSerde.shape } },
      status: { shape: statusSerde.shape },
    },
  },
  encode(value) {
    return value;
  },
  decode() {
    throw new Error('edit status is serialize-only');
  },
});

function proof(intent: QueueEditIntent, receipt: SqlImmediateReceipt): CatalogMutationProofDto {
  return CatalogMutationProofDto.new({
    operation_id: receipt.operationId,
    conversation_id: intent.conversationId,
    epoch: receipt.epoch,
    sql_fence: receipt.sqlFence.position,
    replayed: receipt.replayed,
  }, QUEUE_EDIT_FAMILY);
}

export function editStatus(intent: QueueEditIntent, status: QueueEditStatus): EditStatusResponse {
  let result: EditStatus;
  switch (status.kind) {
    case 'committed':
      result = {
        type: 'committed',
        queue: state(status.queue),
        proof: proof(intent, status.receipt),
      };
      break;
    case 'deleted':
      result = {
        type: 'deleted',
        proof: proof(intent, status.receipt),
        detail: status.detail,
      };
      break;
    case 'notFound':
      result = { type: 'notFound' };
      break;
    case 'unconfirmed':
      result = { type: 'unconfirmed', detail: status.detail };
      break;
  }
  return {
    schemaVersion: 1,
    intent,
    status: result,
  };
}
