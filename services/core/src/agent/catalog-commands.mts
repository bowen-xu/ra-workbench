// Original agent/catalog_commands.rs, c54f796: finite metadata IPC, without model/filesystem/provider access.
import { defineSerde, SerdeError } from '@research-assistant/workbench-backend-sdk/serde';
import { BINDING_KIND } from './binding-kinds.mts';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { CatalogError, type CatalogQuery, type ConversationBinding, type ConversationSummary } from '@research-assistant/agent-core/conversation';
import type { SqliteConversationCatalog, ConversationActivity } from './repository/catalog.mts';
import { executeArchive, executeArchiveStatus, type ArchiveRequest, type ArchiveProofDto, type ArchiveStatusResponse } from './catalog-commands/archive.mts';
import { executeCreateBound, executeCreateBoundStatus, type CreateBoundRequest, type CreateBoundProofDto, type CreateBoundStatusResponse } from './catalog-commands/creation.mts';
import { executeRename, executeRenameStatus, type RenameRequest, type RenameProofDto, type RenameStatusResponse } from './catalog-commands/rename.mts';

export * from './catalog-commands/mutation.mts';
export * from './catalog-commands/archive.mts';
export * from './catalog-commands/creation.mts';
export * from './catalog-commands/rename.mts';

export interface CursorDto {
  createdAt: string;
  id: string;
}
export const CursorDtoSerde = defineSerde<CursorDto>({
  kind: 'struct',
  denyUnknown: true,
  fields: { createdAt: { shape: { kind: 'string' } }, id: { shape: { kind: 'uuid' } } },
});
/** The kind of a conversation binding, as stored. A package may provide it, so Core checks only the shape a package can declare. */
export type BindingKindDto = string;
export const BindingKindDtoSerde = defineSerde<BindingKindDto>({
  kind: 'validated',
  shape: { kind: 'string' },
  validate: (value) => {
    if (typeof value !== 'string' || !BINDING_KIND.test(value)) {
      throw new SerdeError();
    }
  },
});

export class BindingDto {
  constructor(readonly kind: BindingKindDto, readonly resourceId: string) { }
  decode(): ConversationBinding {
    if (rustTrim(this.resourceId) === '' || [...this.resourceId].length > 256 || this.resourceId.includes('\0')) {
      throw new CatalogCommandError('InvalidInput');
    }
    return { kind: this.kind, resourceId: this.resourceId };
  }
}
export const BindingDtoSerde = defineSerde<BindingDto>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      kind: { shape: BindingKindDtoSerde.shape },
      resourceId: { shape: { kind: 'string' } },
    },
  },
  decode(value) {
    const v = value as BindingDto;
    return new BindingDto(v.kind, v.resourceId);
  },
  encode(value) {
    return value;
  },
});

export class ListRequest {
  constructor(readonly internal: boolean, readonly binding: BindingDto | null, readonly archived: boolean, readonly limit: number, readonly before: CursorDto | null) { }
  query(): CatalogQuery {
    if (this.limit === 0 || this.limit > 500 || this.before !== null && !timestampValid(this.before.createdAt)) {
      throw new CatalogCommandError('InvalidInput');
    }
    return {
      internal: this.internal,
      binding: this.binding?.decode() ?? null,
      archived: this.archived,
      limit: this.limit,
      before: this.before === null ? null : { created_at: this.before.createdAt, id: this.before.id },
    };
  }
}
export const ListRequestSerde = defineSerde<ListRequest>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      internal: { shape: { kind: 'bool' }, default: false },
      binding: { shape: { kind: 'option', item: BindingDtoSerde.shape } },
      archived: { shape: { kind: 'bool' } },
      limit: { shape: { kind: 'u32' } },
      before: { shape: { kind: 'option', item: CursorDtoSerde.shape } },
    },
  },
  decode(value) {
    const v = value as ListRequest;
    if (v.limit > 65535)
      throw new CatalogCommandError('InvalidInput');
    return new ListRequest(v.internal, v.binding, v.archived, v.limit, v.before);
  },
  encode(value) {
    return value;
  },
});

export interface ReadRequest {
  id: string;
  binding: BindingDto | null;
}
export const ReadRequestSerde = defineSerde<ReadRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    id: { shape: { kind: 'uuid' } },
    binding: { shape: { kind: 'option', item: BindingDtoSerde.shape } },
  },
});

export class CatalogCommandError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'NotFound' | 'Conflict' | 'Busy' | 'TooLarge' | 'Unavailable' | 'Corrupt') {
    super(kind);
    this.name = 'CatalogCommandError';
  }
  static from(error: unknown): CatalogCommandError {
    if (!(error instanceof CatalogError))
      throw error;
    return new CatalogCommandError(error.code);
  }
  toJSON(): string {
    return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
}
export const CatalogCommandErrorSerde = defineSerde<CatalogCommandError>({
  kind: 'custom',
  read() {
    throw new Error('catalog command error is serialize-only');
  },
  write(value) {
    return (value as CatalogCommandError).toJSON();
  },
});

export function timestampValid(value: string): boolean {
  const bytes = Buffer.from(value);
  if (bytes.length !== 24)
    return false;
  const punctuation: Readonly<Record<number, number>> = {
    4: 45,
    7: 45,
    10: 84,
    13: 58,
    16: 58,
    19: 46,
    23: 90,
  };
  return bytes.every((byte, index) => punctuation[index] === undefined ? byte >= 48 && byte <= 57 : byte === punctuation[index]);
}

export class SummaryDto {
  constructor(readonly internal: boolean, readonly id: string, readonly title: string, readonly archived: boolean, readonly durableCount: bigint, readonly createdAt: string, readonly updatedAt: string) { }
  static tryFrom(value: ConversationSummary): SummaryDto {
    if (value.durable_count > 9007199254740991n || rustTrim(value.title) === '' || [...value.title].length > 180 || value.title.includes('\0') || !timestampValid(value.created_at) || !timestampValid(value.updated_at)) {
      throw new CatalogCommandError('Corrupt');
    }
    return new SummaryDto(value.internal, value.id, value.title, value.archived, value.durable_count, value.created_at, value.updated_at);
  }
  toJSON(): JsonValue {
    return {
      ...(this.internal ? { internal: true } : {}),
      id: this.id,
      title: this.title,
      archived: this.archived,
      durableCount: this.durableCount,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}
export const SummaryDtoSerde = defineSerde<SummaryDto>({
  kind: 'custom',
  read() {
    throw new Error('catalog summary is serialize-only');
  },
  write(value) {
    return (value as SummaryDto).toJSON();
  },
});

export interface ListResponse {
  schemaVersion: number;
  conversations: readonly SummaryDto[];
  next: CursorDto | null;
}
export const ListResponseSerde = defineSerde<ListResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversations: { shape: { kind: 'array', item: SummaryDtoSerde.shape } },
    next: { shape: { kind: 'option', item: CursorDtoSerde.shape } },
  },
});

export interface MetadataResponse {
  schemaVersion: number;
  conversation: SummaryDto;
}
export const MetadataResponseSerde = defineSerde<MetadataResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversation: { shape: SummaryDtoSerde.shape },
  },
});

export interface ActivityRequest {
  binding: BindingDto | null;
}
export const ActivityRequestSerde = defineSerde<ActivityRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { binding: { shape: { kind: 'option', item: BindingDtoSerde.shape } } },
});

export interface ActivityResponse {
  schemaVersion: number;
  running: readonly ConversationActivity[];
}
export const ActivityResponseSerde = defineSerde<ActivityResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    running: {
      shape: {
        kind: 'array',
        item: {
          kind: 'struct',
          denyUnknown: false,
          fields: { id: { shape: { kind: 'uuid' } }, internal: { shape: { kind: 'bool' } } },
        },
      },
    },
  },
});
export const agentCreateBoundConversation = (catalog: SqliteConversationCatalog, request: CreateBoundRequest): Promise<CreateBoundProofDto> => executeCreateBound(catalog, request);
export const agentReadBoundConversationCreationStatus = (catalog: SqliteConversationCatalog, request: CreateBoundRequest): Promise<CreateBoundStatusResponse> => executeCreateBoundStatus(catalog, request);

export async function agentReadConversationMetadata(catalog: SqliteConversationCatalog, request: ReadRequest): Promise<MetadataResponse> {
  const binding = request.binding?.decode() ?? null;
  let conversation;
  try {
    conversation = await catalog.read(request.id, binding);
  } catch (cause) {
    throw CatalogCommandError.from(cause);
  }
  return { schemaVersion: 1, conversation: SummaryDto.tryFrom(conversation) };
}

export async function agentReadConversationActivity(catalog: SqliteConversationCatalog, request: ActivityRequest): Promise<ActivityResponse> {
  const binding = request.binding?.decode() ?? null;
  let running;
  try {
    running = await catalog.activity(binding);
  } catch (cause) {
    throw CatalogCommandError.from(cause);
  }
  return { schemaVersion: 1, running };
}

export async function agentListConversations(catalog: SqliteConversationCatalog, request: ListRequest): Promise<ListResponse> {
  const query = request.query();
  let page;
  try {
    page = await catalog.list(query);
  } catch (cause) {
    throw CatalogCommandError.from(cause);
  }
  return {
    schemaVersion: 1,
    conversations: page.conversations.map(SummaryDto.tryFrom),
    next: page.next === null ? null : { createdAt: page.next.created_at, id: page.next.id },
  };
}
export const agentRenameConversation = (catalog: SqliteConversationCatalog, request: RenameRequest): Promise<RenameProofDto> => executeRename(catalog, request);
export const agentReadConversationRenameStatus = (catalog: SqliteConversationCatalog, request: RenameRequest): Promise<RenameStatusResponse> => executeRenameStatus(catalog, request);
export const agentSetConversationArchived = (catalog: SqliteConversationCatalog, request: ArchiveRequest): Promise<ArchiveProofDto> => executeArchive(catalog, request);
export const agentReadConversationArchiveStatus = (catalog: SqliteConversationCatalog, request: ArchiveRequest): Promise<ArchiveStatusResponse> => executeArchiveStatus(catalog, request);
