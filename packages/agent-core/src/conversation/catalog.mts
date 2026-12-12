// Port of conversation/catalog.rs at Workbench c54f796; metadata never acquires the event writer.
import type { ConversationId } from './identity.mts';
import type { ArchiveConversation, ArchiveProof, ArchiveStatus, CreateBoundConversation, CreateBoundProof, CreateBoundStatus, RenameConversation, RenameProof, RenameStatus } from './catalog/mutation.mts';

export * from './catalog/mutation.mts';
export type { BindingKind, ConversationBinding } from './catalog.wire.mts';
export { BindingKindSerde, ConversationBindingSerde } from './catalog.wire.mts';
import type { ConversationBinding } from './catalog.wire.mts';

export interface ConversationSummary {
  readonly internal: boolean;
  readonly id: ConversationId;
  readonly title: string;
  readonly archived: boolean;
  readonly durable_count: bigint;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CatalogCursor {
  readonly created_at: string;
  readonly id: ConversationId;
}

export interface CatalogQuery {
  readonly internal: boolean;
  readonly binding: ConversationBinding | null;
  readonly archived: boolean;
  readonly limit: number;
  readonly before: CatalogCursor | null;
}

export interface CatalogPage {
  readonly conversations: readonly ConversationSummary[];
  readonly next: CatalogCursor | null;
}
const MESSAGES = {
  InvalidInput: 'invalid conversation catalog input',
  NotFound: 'conversation not found',
  Conflict: 'conversation changed since it was read',
  Busy: 'conversation has an unfinished turn',
  TooLarge: 'conversation exceeds the validated history budget',
  Unavailable: 'conversation catalog unavailable',
  Corrupt: 'conversation metadata is corrupt',
} as const;

export class CatalogError extends Error {
  readonly code: keyof typeof MESSAGES;
  constructor(code: CatalogError['code']) {
    super(MESSAGES[code]);
    this.name = 'CatalogError';
    this.code = code;
  }
}
export type CatalogFuture<T> = Promise<T>;

export interface ConversationCatalog {
  createBound(command: CreateBoundConversation): Promise<CreateBoundProof>;
  createBoundStatus(command: CreateBoundConversation): Promise<CreateBoundStatus>;
  read(id: ConversationId, binding: ConversationBinding | null): Promise<ConversationSummary>;
  setArchived(command: ArchiveConversation): Promise<ArchiveProof>;
  archiveStatus(command: ArchiveConversation): Promise<ArchiveStatus>;
  list(query: CatalogQuery): Promise<CatalogPage>;
  rename(command: RenameConversation): Promise<RenameProof>;
  renameStatus(command: RenameConversation): Promise<RenameStatus>;
}
