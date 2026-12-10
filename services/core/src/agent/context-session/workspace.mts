// Original context_session/workspace.rs: editable directory is configuration on the same conversation identity.
import {join} from 'node:path';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/index.mts';
import {CatalogCommandError} from '../catalog-commands.mts';
import type {SqliteConversationCatalog} from '../repository/catalog.mts';
import type {AgentSessionService} from '../service.mts';
import {RESOURCE_KINDS} from './sources/contracts.mts';
export interface Directory {manuscriptId: string; title: string; path: string}
export interface Change {conversationId: string; expectedDirectoryId: string | null; directoryId: string | null}
export const DirectorySerde = defineSerde<Directory>({kind: 'struct', denyUnknown: false, fields: {manuscriptId: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}}, path: {shape: {kind: 'string'}}}});
export const ChangeSerde = defineSerde<Change>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, expectedDirectoryId: {shape: {kind: 'option', item: {kind: 'uuid'}}}, directoryId: {shape: {kind: 'option', item: {kind: 'uuid'}}}}});
function directory(id: string, title: string, root: string): Directory {return {manuscriptId: id, title, path: join(root, id, 'source')};}
const DIRECTORY_KIND = 'manuscript';
/** The plan-6.5 ask: the directory question answered by the providing package on
 * its own connection. `null` when no package declares it. */
type DirectoryAsk = (question: JsonValue) => Promise<unknown>;
function directoryProvider(store: AppStore): {readonly kind: string; readonly ask: DirectoryAsk} | null {
  const providers = store.contextSourceProviders();
  if (providers === null) return null;
  const matched = RESOURCE_KINDS.filter(kind => providers.provider(kind)?.directory !== undefined);
  if (matched.length !== 1) return null;
  const kind = matched[0]!;
  return {kind, ask: question => providers.question(kind, 'directory', question)};
}
/** The answer's only sanctioned shape: identities and titles the package serves. */
function rowsOf(answer: unknown): ReadonlyArray<{readonly id: string; readonly title: string}> {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new CatalogCommandError('Unavailable');
  const record = answer as {readonly directories?: unknown; readonly manuscripts?: unknown};
  const list = record.directories ?? record.manuscripts;
  if (!Array.isArray(list) || list.some(row => typeof row !== 'object' || row === null || typeof (row as {id?: unknown}).id !== 'string' || typeof (row as {title?: unknown}).title !== 'string')) throw new CatalogCommandError('Unavailable');
  return list as ReadonlyArray<{readonly id: string; readonly title: string}>;
}
/** The conversation's bound directory resource: Core's own binding table, no join. */
async function boundDirectory(db: Connection, conversation: string, kind = DIRECTORY_KIND): Promise<string | null> {
  try {const row = await db.get('select resource_id from agent_conversation_bindings where conversation_id=?1 and resource_kind=?2 order by resource_id limit 1', [conversation, kind]); return row === undefined ? null : String(row.resource_id);} catch {throw new CatalogCommandError('Unavailable');}
}
/** The title by id: the package's ask when it declares the question, else Core's join. */
async function titleBy(db: Connection, ask: DirectoryAsk | null, id: string, root: string): Promise<Directory | null> {
  if (ask !== null) {const rows = rowsOf(await ask({question: 'title', id})); const row = rows[0]; return row === undefined ? null : directory(row.id, row.title, root);}
  try {const row = await db.get('select id,title from manuscripts where id=?1 and status=\'active\'', [id]); return row === undefined ? null : directory(String(row.id), String(row.title), root);} catch {throw new CatalogCommandError('Unavailable');}
}
export async function read(db: Connection, id: string, root: string): Promise<Directory | null> {try {const row = await db.get("select m.id,m.title from agent_conversation_bindings b join manuscripts m on m.id=b.resource_id\n         where b.conversation_id=?1 and b.resource_kind='manuscript' order by b.resource_id limit 1", [id]); return row === undefined ? null : directory(String(row.id), String(row.title), root);} catch {throw new CatalogCommandError('Unavailable');}}
export const agentReadContextDirectory = (store: AppStore, conversation: string) => readDirectory(store, conversation);
export async function readDirectory(store: AppStore, conversation: string): Promise<Directory | null> {
  const provider = directoryProvider(store);
  if (provider !== null) {const guard = await store.connection(); let bound: string | null; try {bound = await boundDirectory(guard.raw, conversation, provider.kind);} finally {await guard.close();}
    if (bound === null) return null;
    const rows = rowsOf(await provider.ask({question: 'title', id: bound})); const row = rows[0]; return row === undefined ? null : directory(row.id, row.title, store.workspaceResourceDirectory());}
  const guard = await store.connection(); try {return await read(guard.raw, conversation, store.workspaceResourceDirectory());} finally {await guard.close();}
}
export const agentListContextDirectories = (store: AppStore) => listDirectories(store);
export async function listDirectories(store: AppStore): Promise<Directory[]> {
  const provider = directoryProvider(store);
  if (provider !== null) {const rows = rowsOf(await provider.ask({question: 'list'})); return rows.map(row => directory(row.id, row.title, store.workspaceResourceDirectory()));}
  const guard = await store.connection(); try {const rows = await guard.raw.all("select id,title from manuscripts where status='active' order by title,id"); return rows.map(row => directory(String(row.id), String(row.title), store.workspaceResourceDirectory()));} catch {throw new CatalogCommandError('Unavailable');} finally {await guard.close();}
}
export async function changeIn(db: Connection, request: Change, watermark: bigint, root: string, ask: DirectoryAsk | null = null, requireRecovery?: () => void, kind = DIRECTORY_KIND): Promise<Directory | null> {
  // The package answers before Core takes the transaction; the swap stays Core's.
  if (request.directoryId !== null && ask !== null) {const rows = rowsOf(await ask({question: 'title', id: request.directoryId})); if (rows.length === 0) throw new CatalogCommandError('NotFound');}
  try {await db.exec('BEGIN IMMEDIATE');} catch {throw new CatalogCommandError('Unavailable');}
  try {let valid; try {valid = Boolean((await db.get('select exists(select 1 from agent_conversations where id=?1 and archived=0 and durable_count=?2) as valid', [request.conversationId, watermark]))?.valid);} catch {throw new CatalogCommandError('Unavailable');} const current = ask !== null ? await boundDirectory(db, request.conversationId, kind) : (await read(db, request.conversationId, root))?.manuscriptId ?? null; if (!valid || current !== request.expectedDirectoryId) throw new CatalogCommandError('Conflict');
    if (request.directoryId !== null && ask === null) {let active; try {active = Boolean((await db.get("select exists(select 1 from manuscripts where id=?1 and status='active') as active", [request.directoryId]))?.active);} catch {throw new CatalogCommandError('Unavailable');} if (!active) throw new CatalogCommandError('NotFound');}
    try {await db.run('delete from agent_conversation_bindings where conversation_id=?1 and resource_kind=?2', [request.conversationId, kind]); if (request.directoryId !== null) await db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,?2,?3)', [request.conversationId, kind, request.directoryId]);} catch {throw new CatalogCommandError('Unavailable');}
    const result = ask !== null ? (request.directoryId === null ? null : await titleBy(db, ask, request.directoryId, root)) : await read(db, request.conversationId, root); try {await db.exec('COMMIT');} catch {if (!db.inTransaction) requireRecovery?.(); throw new CatalogCommandError('Unavailable');} return result;
  } finally {if (db.inTransaction) try {await db.exec('ROLLBACK');} catch (cause) {requireRecovery?.(); throw cause;}}
}
export const agentSetContextDirectory = (store: AppStore, catalog: SqliteConversationCatalog, sessions: AgentSessionService, request: Change) => setDirectory(store, catalog, sessions, request);
export async function setDirectory(store: AppStore, catalog: SqliteConversationCatalog, sessions: AgentSessionService, request: Change): Promise<Directory | null> {
  // Eager owned job keeps the same admission reservation until SQL actually settles.
  const worker = (async () => {
    let reserved; try {reserved = sessions.tasks().reserveIdle(request.conversationId);} catch {throw new CatalogCommandError('Busy');}
    using reservation = reserved;
    if ((await catalog.read(request.conversationId, null)).archived) throw new CatalogCommandError('Conflict');
    let snapshot; try {snapshot = await catalog.exportSnapshot(request.conversationId);} catch {throw new CatalogCommandError('Unavailable');}
    const provider = directoryProvider(store);
    if (provider !== null && request.directoryId !== null) {
      const scoped = store.contextSourceProviders()!.withQuestionScope;
      if (scoped === undefined) throw new CatalogCommandError('Unavailable');
      return await scoped(provider.kind, 'directory', async scope => {
        let first = true;
        return changeIn(scope.db, request, snapshot.watermark, store.workspaceResourceDirectory(), question => {
          if (first) {first = false; return scope.read(question);}
          return scope.readIn(question);
        }, () => scope.requireRecovery(), provider.kind);
      });
    }
    const guard = await store.connection();
    try {return await changeIn(guard.raw, request, snapshot.watermark, store.workspaceResourceDirectory(), provider?.ask ?? null, undefined, provider?.kind ?? DIRECTORY_KIND);} finally {await guard.close();}
  })(); return worker;
}
