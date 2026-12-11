// Original core/agent/export_commands.rs, c54f796. Snapshot export has no filesystem side effects.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { ConversationId, ConversationExport } from '@research-assistant/agent-core/conversation';
import { SnapshotExportError, type SqliteConversationCatalog } from './repository/catalog.mts';

export class ExportRequest {
  constructor(readonly conversationId: string) { }
  identity(): ConversationId {
    if (isNilUuid(this.conversationId)) {
      throw new ExportCommandError('InvalidInput');
    }
    return this.conversationId as ConversationId;
  }
}
export const ExportRequestSerde = defineSerde<ExportRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: { conversationId: { shape: { kind: 'uuid' } } },
  },
  decode(value) {
    return new ExportRequest((value as ExportRequest).conversationId);
  },
  encode(value) {
    return value;
  },
});

export class ExportCommandError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'NotFound' | 'TooLarge' | 'Corrupt' | 'Unavailable') {
    super(kind);
    this.name = 'ExportCommandError';
  }
  static from(error: unknown): ExportCommandError {
    if (!(error instanceof SnapshotExportError))
      throw error;
    return new ExportCommandError(error.code);
  }
  toJSON(): string {
    return this.kind[0]!.toLowerCase() + this.kind.slice(1);
  }
}
export const ExportCommandErrorSerde = defineSerde<ExportCommandError>({
  kind: 'custom',
  read() {
    throw new Error('export error is serialize-only');
  },
  write(value) {
    return (value as ExportCommandError).toJSON();
  },
});

export async function agentExportConversationSnapshot(catalog: SqliteConversationCatalog, request: ExportRequest): Promise<ConversationExport> {
  const id = request.identity();
  try {
    return await catalog.exportSnapshot(id);
  } catch (cause) {
    throw ExportCommandError.from(cause);
  }
}
