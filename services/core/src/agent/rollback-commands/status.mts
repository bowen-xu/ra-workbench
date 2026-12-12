// Original rollback_commands/status.rs, c54f796. A committed authorization does not prove journal rollback.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { AuthorizeRollback, type SqlImmediateStatus } from '../../data-interface/sql-immediate/types.mts';
import { BindingDtoSerde, type BindingDto } from '../catalog-commands.mts';
import type { SqliteConversationCatalog } from '../repository/catalog.mts';
import { RollbackCommandError, authorizationError } from '../rollback-commands.mts';

export class AuthorizationStatusRequest {
  constructor(readonly schemaVersion: number, readonly conversationId: string, readonly requestId: string, readonly binding: BindingDto) { }
  decode(): AuthorizeRollback {
    if (this.schemaVersion !== 1 || isNilUuid(this.conversationId) || isNilUuid(this.requestId)) {
      throw new RollbackCommandError('InvalidInput');
    }
    let binding;
    try {
      binding = this.binding.decode();
    } catch {
      throw new RollbackCommandError('InvalidInput');
    }
    return new AuthorizeRollback(this.requestId, this.conversationId as ConversationId, binding);
  }
}
export const AuthorizationStatusRequestSerde = defineSerde<AuthorizationStatusRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      conversationId: { shape: { kind: 'uuid' } },
      requestId: { shape: { kind: 'uuid' } },
      binding: { shape: BindingDtoSerde.shape },
    },
  },
  decode(value) {
    const v = value as AuthorizationStatusRequest;
    return new AuthorizationStatusRequest(v.schemaVersion, v.conversationId, v.requestId, v.binding);
  },
  encode(value) {
    return value;
  },
});
export type AuthorizationStatus = {
  type: 'committed';
  epoch: string;
  sqlFence: string;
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
export const AuthorizationStatus = {
  from(status: SqlImmediateStatus): AuthorizationStatus {
    switch (status.kind) {
      case 'committed': return {
        type: 'committed',
        epoch: status.receipt.epoch,
        sqlFence: status.receipt.sqlFence.position.toString(),
      };
      case 'noSqlReceipt': return {
        type: 'noSqlReceipt',
        epoch: status.epoch,
        sqlFence: status.sqlFence.position.toString(),
        closed: status.closed,
      };
      case 'unconfirmed': return {
        type: 'unconfirmed',
        epoch: status.epoch,
        sqlFence: status.sqlFence.position.toString(),
        blocked: status.blocked,
        closed: status.closed,
        reason: status.reason,
      };
    }
  },
};
export const AuthorizationStatusSerde = defineSerde<AuthorizationStatus>({
  kind: 'enum',
  tag: 'type',
  variants: [
    {
      name: 'committed',
      shape: {
        kind: 'struct',
        denyUnknown: false,
        fields: { epoch: { shape: { kind: 'uuid' } }, sqlFence: { shape: { kind: 'string' } } },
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

export interface AuthorizationStatusResponse {
  schemaVersion: number;
  conversationId: string;
  requestId: string;
  status: AuthorizationStatus;
}
export const AuthorizationStatusResponseSerde = defineSerde<AuthorizationStatusResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    status: { shape: AuthorizationStatusSerde.shape },
  },
});

export async function executeStatus(catalog: SqliteConversationCatalog, input: AuthorizationStatusRequest): Promise<AuthorizationStatusResponse> {
  const command = input.decode();
  let status;
  try {
    status = await catalog.readRollbackAuthorizationStatus(command);
  } catch (cause) {
    throw authorizationError(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: command.conversationId,
    requestId: command.operationId,
    status: AuthorizationStatus.from(status),
  };
}
