// Original workspace_review_commands: read-only changes never grant tool or write access.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { MAX_FILE_BYTES, validatePath, type FileVersion, type FileChange, type FileChangeKind } from '@research-assistant/agent-core/workspace';
import type { AppStore } from '../storage/index.mts';
import { Scope, ScopeSerde, Confirmation, ConfirmationSerde, Error as CommandError, error } from './workspace-commands.mts';
import { WorkspaceSubmissionService } from './workspace-submission.mts';
import { latestBindingForScope } from './workspace-delivery-commands.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';
import type { ReviewContent } from './workspace/lease/review.mts';

export class Version {
  constructor(readonly sha256: string, readonly byteSize: bigint, readonly executable: boolean) { }
  native(): FileVersion {
    if (Buffer.byteLength(this.sha256) !== 64 || ![...Buffer.from(this.sha256)].every(b => b >= 48 && b <= 57 || b >= 97 && b <= 102) || this.byteSize > MAX_FILE_BYTES) {
      throw new CommandError('InvalidInput');
    }
    return {
      sha256: this.sha256,
      byte_size: this.byteSize,
      executable: this.executable,
    };
  }
  static from(value: FileVersion): Version {
    return new Version(value.sha256, value.byte_size, value.executable);
  }
}
export const VersionSerde = defineSerde<Version>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      sha256: { shape: { kind: 'string' } },
      byteSize: { shape: { kind: 'u64' } },
      executable: { shape: { kind: 'bool' } },
    },
  },
  decode(value) {
    const v = value as Version;
    return new Version(v.sha256, v.byteSize, v.executable);
  },
  encode(value) {
    return value;
  },
});

export interface FileRequest {
  binding: Confirmation;
  path: string;
  before: Version | null;
  after: Version | null;
}
export const FileRequestSerde = defineSerde<FileRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    binding: { shape: { kind: 'ref', resolve: () => ConfirmationSerde.shape } },
    path: { shape: { kind: 'string' } },
    before: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => VersionSerde.shape } } },
    after: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => VersionSerde.shape } } },
  },
});

export interface Change {
  path: string;
  kind: FileChangeKind;
  before: Version | null;
  after: Version | null;
  hasEditorBuffer: boolean;
}
export const changeFrom = (value: FileChange): Change => ({
  path: value.path,
  kind: value.kind,
  before: value.before === null ? null : Version.from(value.before),
  after: value.after === null ? null : Version.from(value.after),
  hasEditorBuffer: value.source !== null && value.source.editor !== null,
});
export const ChangeSerde = defineSerde<Change>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    path: { shape: { kind: 'string' } },
    kind: {
      shape: {
        kind: 'enum',
        variants: ['added', 'modified', 'deleted'].map(name => ({
          name,
          unit: true,
          shape: { kind: 'unit' },
        })),
      },
    },
    before: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => VersionSerde.shape } } },
    after: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => VersionSerde.shape } } },
    hasEditorBuffer: { shape: { kind: 'bool' } },
  },
});

export interface Review {
  schemaVersion: number;
  binding: Confirmation;
  changes: readonly Change[];
}
export const ReviewSerde = defineSerde<Review>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    binding: { shape: { kind: 'ref', resolve: () => ConfirmationSerde.shape } },
    changes: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => ChangeSerde.shape } } },
  },
});
export type Content = {
  kind: 'text';
  text: string;
} | {
  kind: 'binary' | 'tooLarge';
};
export const contentFrom = (value: ReviewContent): Content => value.kind === 'Text' ? { kind: 'text', text: value.text } : { kind: value.kind === 'Binary' ? 'binary' : 'tooLarge' };
export const ContentSerde = defineSerde<Content>({
  kind: 'enum',
  tag: 'kind',
  content: 'text',
  variants: [
    { name: 'text', shape: { kind: 'string' } },
    ...['binary', 'tooLarge'].map(name => ({
      name,
      unit: true,
      shape: { kind: 'unit' } as const,
    })),
  ],
});

export interface FileReview {
  schemaVersion: number;
  binding: Confirmation;
  change: Change;
  before: Content | null;
  after: Content | null;
}
export const FileReviewSerde = defineSerde<FileReview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    binding: { shape: { kind: 'ref', resolve: () => ConfirmationSerde.shape } },
    change: { shape: { kind: 'ref', resolve: () => ChangeSerde.shape } },
    before: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ContentSerde.shape } } },
    after: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ContentSerde.shape } } },
  },
});
const via = async <T,>(body: () => Promise<T>): Promise<T> => {
  try {
    return await body();
  } catch (cause) {
    throw error(cause);
  }
};

export async function review(store: AppStore, scope: Scope): Promise<Review> {
  scope.validate();
  const retention = new WorkerRetention();
  let binding;
  try {
    try {
      binding = await retention.spawn(async () => {
        let db;
        try {
          db = await store.connection();
        } catch {
          throw new CommandError('Unavailable');
        }
        try {
          return await latestBindingForScope(db.raw, scope);
        } finally {
          await db.close();
        }
      });
    } catch (cause) {
      if (cause instanceof CommandError)
        throw cause;
      throw new CommandError('Unavailable');
    }
  } finally {
    await retention[Symbol.asyncDispose]();
  }
  return reviewBinding(store, binding);
}

export async function reviewBinding(store: AppStore, request: Confirmation): Promise<Review> {
  const binding = request.binding();
  const value = await via(() => WorkspaceSubmissionService.fromAppStore(store).reviewWorkspaceBinding(binding));
  return {
    schemaVersion: 1,
    binding: request,
    changes: value.changes.map(changeFrom),
  };
}

export async function reviewFile(store: AppStore, request: FileRequest): Promise<FileReview> {
  const binding = request.binding.binding();
  try {
    validatePath(request.path);
  } catch {
    throw new CommandError('InvalidInput');
  }
  const before = request.before?.native() ?? null;
  const after = request.after?.native() ?? null;
  if (before === null && after === null)
    throw new CommandError('InvalidInput');
  const content = await via(() => WorkspaceSubmissionService.fromAppStore(store).reviewWorkspaceChange(binding, request.path, before, after));
  return {
    schemaVersion: 1,
    binding: request.binding,
    change: changeFrom(content.change),
    before: content.before === null ? null : contentFrom(content.before),
    after: content.after === null ? null : contentFrom(content.after),
  };
}

export interface HistoryRequest {
  conversationId: string;
  resourceId: string;
  cursor: string | null;
  limit: number;
}
export const HistoryRequestSerde = defineSerde<HistoryRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    cursor: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    limit: { shape: { kind: 'u32' } },
  },
});

export interface HistoryEntry {
  scope: Scope;
  turnId: string;
  createdAt: string;
  publishedProposalId: string | null;
}

export interface HistoryPage {
  schemaVersion: number;
  entries: readonly HistoryEntry[];
  nextCursor: string | null;
}
export const HistoryPageSerde = defineSerde<HistoryPage>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    entries: {
      shape: {
        kind: 'array',
        item: {
          kind: 'struct',
          denyUnknown: false,
          fields: {
            scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
            turnId: { shape: { kind: 'uuid' } },
            createdAt: { shape: { kind: 'string' } },
            publishedProposalId: { shape: { kind: 'option', item: { kind: 'uuid' } }, skipNone: true },
          },
        },
      },
    },
    nextCursor: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});

export async function history(store: AppStore, request: HistoryRequest): Promise<HistoryPage> {
  if ([request.conversationId, request.resourceId, request.cursor].includes('00000000-0000-0000-0000-000000000000') || request.limit < 1 || request.limit > 100) {
    throw new CommandError('InvalidInput');
  }
  const page = await via(() => WorkspaceSubmissionService.fromAppStore(store).listWorkspaceReviews(request.conversationId, request.resourceId, request.cursor, request.limit));
  return {
    schemaVersion: 1,
    entries: page.entries.map(entry => ({
      scope: new Scope(request.conversationId, entry.request_id, request.resourceId, entry.context_snapshot_id),
      turnId: entry.turn_id,
      createdAt: entry.created_at,
      publishedProposalId: entry.published_proposal_id,
    })),
    nextCursor: page.next_cursor,
  };
}

function supported(): void {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
}
export const agentReviewWorkspaceBinding = (store: AppStore, request: Confirmation) => {
  supported();
  return reviewBinding(store, request);
};
export const agentReviewWorkspace = (store: AppStore, request: Scope) => {
  supported();
  return review(store, request);
};
export const agentReviewWorkspaceFile = (store: AppStore, request: FileRequest) => {
  supported();
  return reviewFile(store, request);
};
export const agentListWorkspaceReviews = (store: AppStore, request: HistoryRequest) => {
  supported();
  return history(store, request);
};
