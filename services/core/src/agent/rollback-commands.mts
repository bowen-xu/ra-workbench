import { SqlImmediateFailureSerde } from '../data-interface/sql-immediate/types.mts';
// Original core/agent/rollback_commands.rs, c54f796. Host authorization precedes journal rollback admission.
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { type ConversationBinding, type ConversationId, CatalogError } from '@research-assistant/agent-core/conversation';
import { SqlImmediateFailure } from '../data-interface/index.mts';
import { AuthorizationError, type SqliteConversationCatalog } from './repository/catalog.mts';
import { BindingDtoSerde, type BindingDto } from './catalog-commands.mts';
import { SessionCommandError, MAX_SAFE_SEQ } from './session-commands.mts';
import { AgentServiceError, type AgentSessionService, type ConversationRollbackRequest } from './service.mts';
import { executeStatus, type AuthorizationStatusRequest } from './rollback-commands/status.mts';

export * from './rollback-commands/status.mts';

export class RollbackRequest {
  constructor(readonly schemaVersion: number, readonly conversationId: string, readonly requestId: string, readonly binding: BindingDto, readonly expectedWatermark: bigint, readonly expectedLastTurn: string, readonly userTurns: number) { }
  decode(): readonly [ConversationRollbackRequest, ConversationBinding] {
    if (this.schemaVersion !== 1 || isNilUuid(this.conversationId) || isNilUuid(this.requestId) || isNilUuid(this.expectedLastTurn) || this.userTurns === 0 || this.expectedWatermark >= MAX_SAFE_SEQ) {
      throw new RollbackCommandError('InvalidInput');
    }
    let binding;
    try {
      binding = this.binding.decode();
    } catch {
      throw new RollbackCommandError('InvalidInput');
    }
    return [
      {
        conversation_id: this.conversationId as ConversationId,
        request_id: this.requestId,
        expected_watermark: this.expectedWatermark,
        expected_last_turn: this.expectedLastTurn,
        user_turns: this.userTurns,
      },
      binding,
    ];
  }
}
export const RollbackRequestSerde = defineSerde<RollbackRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      conversationId: { shape: { kind: 'uuid' } },
      requestId: { shape: { kind: 'uuid' } },
      binding: { shape: BindingDtoSerde.shape },
      expectedWatermark: { shape: { kind: 'u64' } },
      expectedLastTurn: { shape: { kind: 'uuid' } },
      userTurns: { shape: { kind: 'u32' } },
    },
  },
  decode(value) {
    const v = value as RollbackRequest;
    return new RollbackRequest(v.schemaVersion, v.conversationId, v.requestId, v.binding, v.expectedWatermark, v.expectedLastTurn, v.userTurns);
  },
  encode(value) {
    return value;
  },
});

export interface RollbackResponse {
  schemaVersion: number;
  conversationId: string;
  requestId: string;
  watermark: bigint;
}
export const RollbackResponseSerde = defineSerde<RollbackResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    watermark: { shape: { kind: 'u64' } },
  },
});

export class RollbackCommandError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'HostUnavailable' | 'Conflict' | 'Session' | 'Storage', readonly original?: SessionCommandError | SqlImmediateFailure) {
    super(original instanceof Error ? original.message : kind);
    this.name = 'RollbackCommandError';
  }
  toJSON(): JsonValue {
    const code = this.kind[0]!.toLowerCase() + this.kind.slice(1);
    return this.kind === 'Session' || this.kind === 'Storage' ? { code, reason: this.original!.toJSON() } : { code };
  }
}
export { RollbackCommandError as Error };
export const RollbackCommandErrorSerde = defineSerde<RollbackCommandError>({
  kind: 'custom',
  read() {
    throw new Error('rollback error is serialize-only');
  },
  write(value) {
    const error = value as RollbackCommandError;
    if (error.kind === 'Storage') {
      if (!(error.original instanceof SqlImmediateFailure)) {
        throw new TypeError('SQL failure owner required');
      }
      return {
        code: 'storage',
        reason: writeShape(SqlImmediateFailureSerde.shape, error.original),
      };
    }
    return error.toJSON();
  },
});

export function catalogError(error: CatalogError): RollbackCommandError {
  switch (error.code) {
    case 'InvalidInput': return new RollbackCommandError('InvalidInput');
    case 'NotFound': return new RollbackCommandError('HostUnavailable');
    case 'Conflict': return new RollbackCommandError('Conflict');
    default: return new RollbackCommandError('Session', new SessionCommandError('Unavailable'));
  }
}

export function authorizationError(error: unknown): RollbackCommandError {
  if (!(error instanceof AuthorizationError))
    throw error;
  const original = error.original;
  if (error.kind === 'Domain') {
    if (!(original instanceof CatalogError))
      throw error;
    return catalogError(original);
  }
  if (!(original instanceof SqlImmediateFailure))
    throw error;
  return new RollbackCommandError('Storage', original);
}

export async function execute(catalog: SqliteConversationCatalog, service: AgentSessionService, input: RollbackRequest): Promise<RollbackResponse> {
  const [request, binding] = input.decode();
  try {
    await catalog.authorizeRollback(request.conversation_id, request.request_id, binding);
  } catch (cause) {
    throw authorizationError(cause);
  }
  return finish(service, request);
}

export async function finish(service: AgentSessionService, request: ConversationRollbackRequest): Promise<RollbackResponse> {
  let receipt;
  try {
    receipt = await service.rollbackConversation(request);
  } catch (cause) {
    throw cause instanceof AgentServiceError && cause.kind === 'RollbackConflict' ? new RollbackCommandError('Conflict') : new RollbackCommandError('Session', SessionCommandError.from(cause));
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversation_id,
    requestId: request.request_id,
    watermark: receipt.watermark,
  };
}
export const agentRollbackConversation = execute;
export const agentReadRollbackAuthorizationStatus = (catalog: SqliteConversationCatalog, request: AuthorizationStatusRequest) => executeStatus(catalog, request);
