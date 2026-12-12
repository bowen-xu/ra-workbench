// Original repository/catalog.rs, c54f796: metadata adapter on the application's unique Database.
import { bindingTargetSql, coreBindingTargetQuery } from '../binding-kinds.mts';
import type { ContextSourceProviders } from '../context-session/source-providers.mts';
import type { SessionKindProviders } from '../session-kinds.mts';
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { CatalogError, type ConversationId, type BindingKind, type ConversationBinding, type ConversationSummary, type CatalogQuery, type CatalogPage, type ConversationCatalog, type CreateBoundConversation, type RenameConversation, type ArchiveConversation } from '@research-assistant/agent-core/conversation';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import { Database } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/app-store.mts';
import { WorkerRetention } from './catalog/worker-retention.mts';
import * as creation from './catalog/creation.mts';
import * as renameOwner from './catalog/rename.mts';
import * as archive from './catalog/archive.mts';
import * as exportOwner from './catalog/export.mts';
import * as activityOwner from './catalog/activity.mts';
import * as searchOwner from './catalog/search.mts';
import * as rollback from './catalog/rollback-authority.mts';
import * as fork from './catalog/fork.mts';
import * as deletion from './catalog/deletion.mts';
import * as forkOrigin from './catalog/fork-origin.mts';

export { WorkerRetention };
export type { ConversationActivity } from './catalog/activity.mts';
export { ValidatedArchive, archiveIn, checkArchiveIn } from './catalog/archive.mts';
export { checkCreateBoundIn, checkCreateBoundTargetIn, createBoundIn } from './catalog/creation.mts';
export { checkRenameIn, renameIn } from './catalog/rename.mts';
export { AuthorizationError, authorizeIn as authorizeRollbackIn, recheckIn as recheckRollbackAuthorityIn } from './catalog/rollback-authority.mts';
export { SnapshotExportError } from './catalog/export.mts';
export * from './catalog/deletion.mts';
export * from './catalog/fork.mts';
export const summaryColumns = "id,title,archived,durable_count,created_at,updated_at,exists(select 1 from agent_internal_conversation_bindings internal where internal.conversation_id=agent_conversations.id) as internal";

export function bindingKind(kind: BindingKind): string {
  return kind;
}
/** Core's own existence query for a kind it provides; undefined for a kind a package provides, whose resources the package answers for before the transaction (`binding-kinds.mts`). */
export function bindingTargetQuery(kind: string): string | undefined {
  return coreBindingTargetQuery(kind);
}
export { bindingTargetSql };

export function validateBinding(binding: ConversationBinding): void {
  if (rustTrim(binding.resourceId) === '' || [...binding.resourceId].length > 256 || binding.resourceId.includes('\0')) {
    throw new CatalogError('InvalidInput');
  }
}

export function decode(row: Readonly<Record<string, unknown>>): ConversationSummary {
  let id: string;
  let count: bigint;
  try {
    id = stringifyUuid(parseUuid(String(row.id)));
    count = BigInt(row.durable_count as bigint);
    if (count < 0n)
      throw new Error();
  } catch {
    throw new CatalogError('Corrupt');
  }
  return {
    id: id as ConversationId,
    title: String(row.title),
    archived: Boolean(row.archived),
    durable_count: count,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    internal: Boolean(row.internal),
  };
}

export class SqliteConversationCatalog implements ConversationCatalog {
  readonly connection: Database;
  workspaceDirectory: string | null = null;
  workerRetention = new WorkerRetention();
  /** The providers of the kinds packages provide, read when asked: `fromAppStore` composes them from the store. */
  sessionKinds: () => SessionKindProviders | null = () => null;
  contextSources: () => ContextSourceProviders | null = () => null;
  constructor(connection: Database | Connection) {
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
  }
  static fromAppStore(store: AppStore): SqliteConversationCatalog {
    const catalog = new SqliteConversationCatalog(store.sharedAgentConnection());
    catalog.workspaceDirectory = store.agentWorkspaceDirectory();
    catalog.sessionKinds = () => store.sessionKinds();
    catalog.contextSources = () => store.contextSourceProviders();
    return catalog;
  }
  run<T>(operation: (db: Connection) => Promise<T>): Promise<T> {
    return this.workerRetention.spawn(async () => {
      let guard;
      try {
        guard = await this.connection.lock();
      } catch {
        throw new CatalogError('Unavailable');
      }
      try {
        return await operation(guard.raw);
      } finally {
        await guard.close();
      }
    });
  }
  createBound(command: CreateBoundConversation) {
    return creation.createOwned(this, command);
  }
  createBoundStatus(command: CreateBoundConversation) {
    return creation.inspectCreation(this, command);
  }
  rename(command: RenameConversation) {
    return renameOwner.renameOwned(this, command);
  }
  renameStatus(command: RenameConversation) {
    return renameOwner.inspectRename(this, command);
  }
  setArchived(command: ArchiveConversation) {
    return archive.archiveOwned(this, command);
  }
  archiveStatus(command: ArchiveConversation) {
    return archive.inspectArchive(this, command);
  }
  async read(id: ConversationId, binding: ConversationBinding | null): Promise<ConversationSummary> {
    if (isNilUuid(id))
      throw new CatalogError('InvalidInput');
    if (binding !== null)
      validateBinding(binding);
    return this.run(async (db) => {
      let row;
      try {
        row = await db.get(`select ${summaryColumns} from agent_conversations where id=?1 and (?2 is null or exists(select 1 from agent_conversation_bindings b where b.conversation_id=agent_conversations.id and b.resource_kind=?2 and b.resource_id=?3))`, [id, binding === null ? null : bindingKind(binding.kind), binding?.resourceId ?? null]);
      } catch {
        throw new CatalogError('Unavailable');
      }
      if (row === undefined)
        throw new CatalogError('NotFound');
      return decode(row);
    });
  }
  async list(query: CatalogQuery): Promise<CatalogPage> {
    if (query.limit === 0 || query.limit > 500)
      throw new CatalogError('InvalidInput');
    if (query.binding !== null)
      validateBinding(query.binding);
    return this.run(async (db) => {
      let rows;
      try {
        rows = await db.all(`select ${summaryColumns} from agent_conversations where archived=?1 and exists(select 1 from agent_internal_conversation_bindings internal where internal.conversation_id=agent_conversations.id)=?7 and (?2 is null or created_at<?2 or (created_at=?2 and id<?3)) and (?5 is null or exists(select 1 from agent_conversation_bindings b where b.conversation_id=agent_conversations.id and b.resource_kind=?5 and b.resource_id=?6)) order by created_at desc,id desc limit ?4`, [
          query.archived ? 1 : 0,
          query.before?.created_at ?? null,
          query.before?.id ?? null,
          query.limit + 1,
          query.binding === null ? null : bindingKind(query.binding.kind),
          query.binding?.resourceId ?? null,
          query.internal ? 1 : 0,
        ]);
      } catch {
        throw new CatalogError('Unavailable');
      }
      const conversations = rows.map(decode);
      const more = conversations.length > query.limit;
      conversations.length = Math.min(conversations.length, query.limit);
      const last = conversations.at(-1);
      return {
        conversations,
        next: more && last !== undefined ? { created_at: last.created_at, id: last.id } : null,
      };
    });
  }
  activity(binding: ConversationBinding | null) {
    return activityOwner.activity(this, binding);
  }
  search(query: Parameters<typeof searchOwner.search>[1]) {
    return searchOwner.search(this, query);
  }
  exportSnapshot(id: ConversationId) {
    return exportOwner.exportSnapshot(this, id);
  }
  projectionSnapshot(id: ConversationId) {
    return exportOwner.projectionSnapshot(this, id);
  }
  validateArchive(command: ArchiveConversation) {
    return archive.validateArchive(this, command);
  }
  prepareChildSubmission(...args: Tail<Parameters<typeof archive.prepareChildSubmission>>) {
    return archive.prepareChildSubmission(this, ...args);
  }
  inspectChildSubmission(...args: Tail<Parameters<typeof archive.inspectChildSubmission>>) {
    return archive.inspectChildSubmission(this, ...args);
  }
  prepareChildCleanup(...args: Tail<Parameters<typeof archive.prepareChildCleanup>>) {
    return archive.prepareChildCleanup(this, ...args);
  }
  inspectChildCleanup(...args: Tail<Parameters<typeof archive.inspectChildCleanup>>) {
    return archive.inspectChildCleanup(this, ...args);
  }
  authorizeRollback(...args: Tail<Parameters<typeof rollback.authorizeRollback>>) {
    return rollback.authorizeRollback(this, ...args);
  }
  readRollbackAuthorizationStatus(...args: Tail<Parameters<typeof rollback.readRollbackAuthorizationStatus>>) {
    return rollback.readRollbackAuthorizationStatus(this, ...args);
  }
  fork(...args: Tail<Parameters<typeof fork.fork>>) {
    return fork.fork(this, ...args);
  }
  readOrigin(...args: Tail<Parameters<typeof forkOrigin.readOrigin>>) {
    return forkOrigin.readOrigin(this, ...args);
  }
  delete(...args: Tail<Parameters<typeof deletion.deleteOwned>>) {
    return deletion.deleteOwned(this, ...args);
  }
  forkInEpoch(...args: Tail<Parameters<typeof fork.forkInEpoch>>) {
    return fork.forkInEpoch(this, ...args);
  }
  forkStatus(...args: Tail<Parameters<typeof fork.forkStatus>>) {
    return fork.forkStatus(this, ...args);
  }
  prepareFork(...args: Tail<Parameters<typeof fork.prepareFork>>) {
    return fork.prepareFork(this, ...args);
  }
  deleteInEpoch(...args: Tail<Parameters<typeof deletion.deleteInEpoch>>) {
    return deletion.deleteInEpoch(this, ...args);
  }
  deletionStatus(...args: Tail<Parameters<typeof deletion.deletionStatus>>) {
    return deletion.deletionStatus(this, ...args);
  }
  collectDeletedWorkspaces() {
    return deletion.collectDeletedWorkspaces(this);
  }
  pendingDeletedWorkspaceOperations() {
    return deletion.pendingDeletedWorkspaceOperations(this);
  }
  publishDeletionBatch(...args: Tail<Parameters<typeof deletion.publishDeletionBatch>>) {
    return deletion.publishDeletionBatch(this, ...args);
  }
  checkDeletionEpoch(...args: Tail<Parameters<typeof deletion.checkDeletionEpoch>>) {
    return deletion.checkDeletionEpoch(this, ...args);
  }
  prepareDeletion(...args: Tail<Parameters<typeof deletion.prepareDeletion>>) {
    return deletion.prepareDeletion(this, ...args);
  }
  prepareBatchDeletion(...args: Tail<Parameters<typeof deletion.prepareBatchDeletion>>) {
    return deletion.prepareBatchDeletion(this, ...args);
  }
  createBoundLegacyForTests(...args: Tail<Parameters<typeof creation.createBoundLegacyForTests>>) {
    return creation.createBoundLegacyForTests(this, ...args);
  }
  renameLegacyForTests(...args: Tail<Parameters<typeof renameOwner.renameLegacyForTests>>) {
    return renameOwner.renameLegacyForTests(this, ...args);
  }
  archiveLegacyForTests(...args: Tail<Parameters<typeof archive.archiveLegacyForTests>>) {
    return archive.archiveLegacyForTests(this, ...args);
  }
}
type Tail<T extends readonly unknown[]> = T extends readonly [unknown, ...infer R] ? R : never;
