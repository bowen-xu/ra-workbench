// Original core/agent/session_commands.rs, Workbench c54f796. Durable sequence numbers remain u64.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { HistoryQuery, StoreError, type ConversationId } from '@research-assistant/agent-core/conversation';
import { SessionError } from '@research-assistant/agent-core/session';
import { encodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { AgentServiceError, type AgentSessionService } from './service.mts';
import { HistorySnapshotError } from './service/history-snapshot.mts';

export const MAX_SAFE_SEQ = 9007199254740991n;

export interface SessionRequest {
  conversationId: string;
}
export const SessionRequestSerde = defineSerde<SessionRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { conversationId: { shape: { kind: 'uuid' } } },
});

export interface HistoryRequest {
  conversationId: string;
  afterSeq: bigint;
  limit: number;
  snapshotId: string | null;
}
export const HistoryRequestSerde = defineSerde<HistoryRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    afterSeq: { shape: { kind: 'u64' } },
    limit: { shape: { kind: 'u16' } },
    snapshotId: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
  },
});

export interface SessionResponse {
  schemaVersion: number;
  conversationId: string;
  watermark: bigint;
}
export const SessionResponseSerde = defineSerde<SessionResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    watermark: { shape: { kind: 'u64' } },
  },
});

export interface HistoryResponse {
  schemaVersion: number;
  conversationId: string;
  afterSeq: bigint;
  events: readonly (AgentEvent | JsonValue)[];
  watermark: bigint;
  nextAfterSeq: bigint | null;
  snapshotId: string | null;
}
const eventsShape = {
  kind: 'custom',
  read() {
    throw new Error('history response is serialize-only');
  },
  write(value: unknown) {
    return (value as readonly (AgentEvent | JsonValue)[]).map(event =>
      typeof event === 'object' && event !== null && 'payload' in event && typeof (event as AgentEvent).payload === 'function'
        ? decodeJsonValue(encodeAgentEvent(event as AgentEvent))
        : (event as JsonValue),
    );
  },
} as const;
export const HistoryResponseSerde = defineSerde<HistoryResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    afterSeq: { shape: { kind: 'u64' } },
    events: { shape: eventsShape },
    watermark: { shape: { kind: 'u64' } },
    nextAfterSeq: { shape: { kind: 'option', item: { kind: 'u64' } } },
    snapshotId: { shape: { kind: 'option', item: { kind: 'uuid' } }, skipNone: true },
  },
});
export type SessionErrorKind = 'InvalidInput' | 'Cancelled' | 'NotFound' | 'Busy' | 'RecoveryRequired' | 'Corrupt' | 'Unavailable' | 'HistorySnapshotExpired' | 'HistorySnapshotTooLarge' | 'Persistence';

export class SessionCommandError extends Error {
  constructor(readonly kind: SessionErrorKind, readonly code?: string, readonly diagnostic?: string) {
    super(diagnostic ?? kind);
    this.name = 'SessionCommandError';
  }
  static from(error: unknown): SessionCommandError {
    if (!(error instanceof AgentServiceError || error instanceof SessionError || error instanceof StoreError)) {
      throw error;
    }
    if (error instanceof StoreError) {
      switch (error.code) {
        case 'NotFound': return new SessionCommandError('NotFound');
        case 'InvalidPage':
        case 'InvalidBatch': return new SessionCommandError('InvalidInput');
        case 'CorruptHistory': return new SessionCommandError('Corrupt');
        case 'WriterConflict':
        case 'AlreadyExists': return new SessionCommandError('Busy');
        case 'Unavailable': return new SessionCommandError('Unavailable');
        case 'Persistence': return new SessionCommandError('Persistence', 'data_persistence_failed', error.diagnostic);
      }
    }
    if (error instanceof SessionError) {
      switch (error.code) {
        case 'RecoveryRequired': return new SessionCommandError('RecoveryRequired');
        case 'Storage': return SessionCommandError.from(error.original as StoreError);
        case 'InvalidBatch': return new SessionCommandError('InvalidInput');
        case 'Projection': return new SessionCommandError('Corrupt');
      }
    }
    switch (error.kind) {
      case 'Session': return SessionCommandError.from(error.original as SessionError);
      case 'Storage': return SessionCommandError.from(error.original as StoreError);
      case 'NotOpen': return new SessionCommandError('NotFound');
      case 'Active':
      case 'Capacity':
      case 'RollbackConflict': return new SessionCommandError('Busy');
      case 'LegacyMigrationIncomplete': return new SessionCommandError('Persistence', 'agent_legacy_migration_incomplete', `旧阅读对话迁移尚未完成，原历史已保留，请核对迁移状态。会话 ID：${String(error.original)}`);
      case 'Unavailable': return new SessionCommandError('Unavailable');
    }
  }
  toJSON(): JsonValue {
    return this.kind === 'Persistence' ? { code: this.code!, message: this.diagnostic! } : this.kind[0]!.toLowerCase() + this.kind.slice(1);
  }
}
export const SessionCommandErrorSerde = defineSerde<SessionCommandError>({
  kind: 'custom',
  read() {
    throw new Error('session error is serialize-only');
  },
  write(value) {
    return (value as SessionCommandError).toJSON();
  },
});

export async function agentCreateSession(service: AgentSessionService, request: SessionRequest): Promise<SessionResponse> {
  let projection;
  try {
    projection = await service.createOrOpen(request.conversationId as ConversationId);
  } catch (cause) {
    throw SessionCommandError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    watermark: projection.seq(),
  };
}

export async function agentOpenSession(service: AgentSessionService, request: SessionRequest): Promise<SessionResponse> {
  let watermark;
  try {
    watermark = await service.openWatermark(request.conversationId as ConversationId);
  } catch (cause) {
    throw SessionCommandError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    watermark,
  };
}
export const agentCreateConversation = agentCreateSession;
export const agentOpenConversation = agentOpenSession;

export async function readPage(service: AgentSessionService, request: HistoryRequest, signal?: AbortSignal): Promise<HistoryResponse> {
  if (request.afterSeq > MAX_SAFE_SEQ || request.limit === 0 || request.limit > 500) {
    throw new SessionCommandError('InvalidInput');
  }
  const id = request.conversationId as ConversationId;
  let query;
  try {
    query = HistoryQuery.new(id, request.afterSeq, request.limit);
  } catch (cause) {
    throw SessionCommandError.from(cause);
  }
  let frozen;
  try {
    frozen = await service.readRawFrozenHistory(query, request.snapshotId, signal);
  } catch (cause) {
    if (cause instanceof HistorySnapshotError) {
      switch (cause.kind) {
        case 'Expired': throw new SessionCommandError('HistorySnapshotExpired');
        case 'TooLarge': throw new SessionCommandError('HistorySnapshotTooLarge');
        case 'InvalidCursor': throw new SessionCommandError('InvalidInput');
        case 'Aborted': throw new SessionCommandError('Cancelled');
        case 'Storage': throw SessionCommandError.from(cause.original!);
      }
    }
    throw cause;
  }
  if (frozen !== null) {
    if (frozen.durable_count > MAX_SAFE_SEQ)
      throw new SessionCommandError('Corrupt');
    if (request.afterSeq > frozen.durable_count) {
      throw new SessionCommandError('InvalidInput');
    }
    const last = request.afterSeq + BigInt(frozen.items.length);
    const next = last < frozen.durable_count ? last : null;
    if (
      last > frozen.durable_count
      || frozen.next_offset !== next
      || (last < frozen.durable_count && frozen.items.length === 0)
      || frozen.items.some((rawEvent, index) => {
        if (typeof rawEvent !== 'object' || rawEvent === null || Array.isArray(rawEvent)) return true;
        const record = rawEvent as Record<string, JsonValue>;
        const expectedSeq = request.afterSeq + BigInt(index) + 1n;
        const observedSeq = typeof record.seq === 'bigint' ? record.seq : typeof record.seq === 'number' && Number.isInteger(record.seq) ? BigInt(record.seq) : null;
        return record.conversationId !== request.conversationId || observedSeq !== expectedSeq;
      })
    ) {
      throw new SessionCommandError('Corrupt');
    }
    service.observeHistorySnapshot(id, frozen.durable_count);
    return {
      schemaVersion: 1,
      conversationId: request.conversationId,
      afterSeq: request.afterSeq,
      events: frozen.items,
      watermark: frozen.durable_count,
      nextAfterSeq: frozen.next_offset,
      snapshotId: frozen.snapshot_id,
    };
  }
  let page;
  try {
    page = await service.readSince(id, request.afterSeq, request.limit);
  } catch (cause) {
    throw SessionCommandError.from(cause);
  }
  if (page.durable_count > MAX_SAFE_SEQ)
    throw new SessionCommandError('Corrupt');
  if (request.afterSeq > page.durable_count) {
    throw new SessionCommandError('InvalidInput');
  }
  const last = request.afterSeq + BigInt(page.items.length);
  const next = last < page.durable_count ? last : null;
  if (last > page.durable_count || page.items.some((event, index) => event.conversationId() !== request.conversationId || event.seq() !== request.afterSeq + BigInt(index) + 1n) || page.next_offset !== next || last < page.durable_count && page.items.length === 0) {
    throw new SessionCommandError('Corrupt');
  }
  service.observeHistorySnapshot(id, page.durable_count);
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    afterSeq: request.afterSeq,
    events: page.items,
    watermark: page.durable_count,
    nextAfterSeq: page.next_offset,
    snapshotId: null,
  };
}
export const agentReadHistory = readPage;

export interface WaitRequest {
  conversationId: string;
  afterSeq: bigint;
  waitMs: number;
}
export const WaitRequestSerde = defineSerde<WaitRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    afterSeq: { shape: { kind: 'u64' } },
    waitMs: { shape: { kind: 'u32' } },
  },
});

export interface WaitResponse {
  schemaVersion: number;
  conversationId: string;
  afterSeq: bigint;
  watermark: bigint | null;
  events: readonly AgentEvent[] | null;
  resyncRequired: boolean | null;
}
export const WaitResponseSerde = defineSerde<WaitResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    afterSeq: { shape: { kind: 'u64' } },
    watermark: { shape: { kind: 'option', item: { kind: 'u64' } } },
    events: { shape: { kind: 'option', item: eventsShape }, skipNone: true },
    resyncRequired: { shape: { kind: 'option', item: { kind: 'bool' } }, skipNone: true },
  },
});

export async function waitForHistory(service: AgentSessionService, request: WaitRequest, signal?: AbortSignal): Promise<WaitResponse> {
  let update;
  try {
    update = await service.waitForAcceptedHistory(request.conversationId as ConversationId, request.afterSeq, request.waitMs, signal);
  } catch (cause) {
    throw SessionCommandError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    afterSeq: request.afterSeq,
    watermark: update.watermark,
    events: update.events,
    resyncRequired: update.resync_required,
  };
}
export const agentWaitForHistory = waitForHistory;
