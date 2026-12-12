// Original catalog_commands/mutation.rs, c54f796: immutable proof/status and safe mutation error.
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { CatalogMutationDiagnosticSerde, CatalogDataFailure, CatalogMutationError, type CatalogMutationProof, type CatalogMutationStatus } from '@research-assistant/agent-core/conversation';
import { CatalogCommandError } from '../catalog-commands.mts';

export class CatalogMutationProofDto {
  readonly schemaVersion = 1;
  readonly result = null;
  constructor(readonly operationId: string, readonly conversationId: string, readonly family: string, readonly epoch: string, readonly sqlFence: string, readonly replayed: boolean) { }
  static new(proof: CatalogMutationProof, family: string): CatalogMutationProofDto {
    return new CatalogMutationProofDto(proof.operation_id, proof.conversation_id, family, proof.epoch, proof.sql_fence.toString(), proof.replayed);
  }
}
export const CatalogMutationProofDtoSerde = defineSerde<CatalogMutationProofDto>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    operationId: { shape: { kind: 'uuid' } },
    conversationId: { shape: { kind: 'uuid' } },
    family: { shape: { kind: 'string' } },
    epoch: { shape: { kind: 'uuid' } },
    sqlFence: { shape: { kind: 'string' } },
    replayed: { shape: { kind: 'bool' } },
    result: { shape: { kind: 'unit' } },
  },
});

export class CatalogMutationCommandError extends Error {
  constructor(readonly kind: 'Domain' | 'Data', readonly original: CatalogCommandError | CatalogDataFailure) {
    super(original.message);
    this.name = 'CatalogMutationCommandError';
  }
  static from(error: unknown): CatalogMutationCommandError {
    if (!(error instanceof CatalogMutationError))
      throw error;
    return error.failure instanceof CatalogDataFailure ? new CatalogMutationCommandError('Data', error.failure) : new CatalogMutationCommandError('Domain', CatalogCommandError.from(error.failure));
  }
  toJSON(): JsonValue {
    if (this.kind === 'Domain')
      return (this.original as CatalogCommandError).toJSON();
    const failure = (this.original as CatalogDataFailure).toJSON();
    return {
      code: 'storage',
      reason: {
        code: failure.code,
        reason: writeShape(CatalogMutationDiagnosticSerde.shape, failure.reason),
      },
    };
  }
}
export const CatalogMutationCommandErrorSerde = defineSerde<CatalogMutationCommandError>({
  kind: 'custom',
  read() {
    throw new Error('catalog mutation error is serialize-only');
  },
  write(value) {
    return (value as CatalogMutationCommandError).toJSON();
  },
});
export type CatalogMutationStatusDto = {
  type: 'committed';
  proof: CatalogMutationProofDto;
} | {
  type: 'noSqlReceipt';
  epoch: string;
  sqlFence: string;
  closed: boolean;
} | {
  type: 'unconfirmed';
  epoch: string;
  sqlFence: string;
  blocked: boolean;
  closed: boolean;
  reason: string;
};
export const CatalogMutationStatusDto = {
  new(status: CatalogMutationStatus, family: string): CatalogMutationStatusDto {
    switch (status.kind) {
      case 'committed': return { type: 'committed', proof: CatalogMutationProofDto.new(status.proof, family) };
      case 'noSqlReceipt': return {
        type: 'noSqlReceipt',
        epoch: status.epoch,
        sqlFence: status.sql_fence.toString(),
        closed: status.closed,
      };
      case 'unconfirmed': return {
        type: 'unconfirmed',
        epoch: status.epoch,
        sqlFence: status.sql_fence.toString(),
        blocked: status.blocked,
        closed: status.closed,
        reason: status.reason,
      };
    }
  },
};
export const CatalogMutationStatusDtoSerde = defineSerde<CatalogMutationStatusDto>({
  kind: 'enum',
  tag: 'type',
  variants: [
    {
      name: 'committed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: { proof: { shape: CatalogMutationProofDtoSerde.shape } },
      },
    },
    {
      name: 'noSqlReceipt',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          epoch: { shape: { kind: 'uuid' } },
          sqlFence: { shape: { kind: 'string' } },
          closed: { shape: { kind: 'bool' } },
        },
      },
    },
    {
      name: 'unconfirmed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: {
          epoch: { shape: { kind: 'uuid' } },
          sqlFence: { shape: { kind: 'string' } },
          blocked: { shape: { kind: 'bool' } },
          closed: { shape: { kind: 'bool' } },
          reason: { shape: { kind: 'string' } },
        },
      },
    },
  ],
});

export class CatalogMutationStatusResponse {
  readonly schemaVersion = 1;
  constructor(readonly operationId: string, readonly conversationId: string, readonly status: CatalogMutationStatusDto) { }
  static new(operationId: string, conversationId: string, status: CatalogMutationStatus, family: string): CatalogMutationStatusResponse {
    return new CatalogMutationStatusResponse(operationId, conversationId, CatalogMutationStatusDto.new(status, family));
  }
}
export const CatalogMutationStatusResponseSerde = defineSerde<CatalogMutationStatusResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    operationId: { shape: { kind: 'uuid' } },
    conversationId: { shape: { kind: 'uuid' } },
    status: { shape: CatalogMutationStatusDtoSerde.shape },
  },
});
