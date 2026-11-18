// Original context_session/workspace.rs: editable directory is configuration on the same conversation identity.
import {join} from 'node:path';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/index.mts';
import {CatalogCommandError} from '../catalog-commands.mts';
import type {SqliteConversationCatalog} from '../repository/catalog.mts';
import type {AgentSessionService} from '../service.mts';
export interface Directory {manuscriptId: string; title: string; path: string}
export interface Change {conversationId: string; expectedDirectoryId: string | null; directoryId: string | null}
export const DirectorySerde = defineSerde<Directory>({kind: 'struct', denyUnknown: false, fields: {manuscriptId: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}}, path: {shape: {kind: 'string'}}}});
export const ChangeSerde = defineSerde<Change>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, expectedDirectoryId: {shape: {kind: 'option', item: {kind: 'uuid'}}}, directoryId: {shape: {kind: 'option', item: {kind: 'uuid'}}}}});
function directory(id: string, title: string, root: string): Directory {return {manuscriptId: id, title, path: join(root, id, 'source')};}
export async function read(db: Connection, id: string, root: string): Promise<Directory | null> {try {const row = await db.get("select m.id,m.title from agent_conversation_bindings b join manuscripts m on m.id=b.resource_id\n         where b.conversation_id=?1 and b.resource_kind='manuscript' order by b.resource_id limit 1", [id]); return row === undefined ? null : directory(String(row.id), String(row.title), root);} catch {throw new CatalogCommandError('Unavailable');}}
export const agentReadContextDirectory = (store: AppStore, conversation: string) => readDirectory(store, conversation);
export async function readDirectory(store: AppStore, conversation: string): Promise<Directory | null> {const guard = await store.connection(); try {return await read(guard.raw, conversation, store.manuscriptDirectory());} finally {await guard.close();}}
export const agentListContextDirectories = (store: AppStore) => listDirectories(store);
export async function listDirectories(store: AppStore): Promise<Directory[]> {const guard = await store.connection(); try {const rows = await guard.raw.all("select id,title from manuscripts where status='active' order by title,id"); return rows.map(row => directory(String(row.id), String(row.title), store.manuscriptDirectory()));} catch {throw new CatalogCommandError('Unavailable');} finally {await guard.close();}}
export async function changeIn(db: Connection, request: Change, watermark: bigint, root: string): Promise<Directory | null> {
  try {await db.exec('BEGIN IMMEDIATE');} catch {throw new CatalogCommandError('Unavailable');}
  try {let valid; try {valid = Boolean((await db.get('select exists(select 1 from agent_conversations where id=?1 and archived=0 and durable_count=?2) as valid', [request.conversationId, watermark]))?.valid);} catch {throw new CatalogCommandError('Unavailable');} const current = await read(db, request.conversationId, root); if (!valid || (current?.manuscriptId ?? null) !== request.expectedDirectoryId) throw new CatalogCommandError('Conflict');
    if (request.directoryId !== null) {let active; try {active = Boolean((await db.get("select exists(select 1 from manuscripts where id=?1 and status='active') as active", [request.directoryId]))?.active);} catch {throw new CatalogCommandError('Unavailable');} if (!active) throw new CatalogCommandError('NotFound');}
    try {await db.run("delete from agent_conversation_bindings where conversation_id=?1 and resource_kind='manuscript'", [request.conversationId]); if (request.directoryId !== null) await db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)", [request.conversationId, request.directoryId]);} catch {throw new CatalogCommandError('Unavailable');}
    const result = await read(db, request.conversationId, root); try {await db.exec('COMMIT');} catch {throw new CatalogCommandError('Unavailable');} return result;
  } finally {if (db.inTransaction) await db.exec('ROLLBACK');}
}
export const agentSetContextDirectory = (store: AppStore, catalog: SqliteConversationCatalog, sessions: AgentSessionService, request: Change) => setDirectory(store, catalog, sessions, request);
export async function setDirectory(store: AppStore, catalog: SqliteConversationCatalog, sessions: AgentSessionService, request: Change): Promise<Directory | null> {
  // Eager owned job keeps the same admission reservation until SQL actually settles.
  const worker = (async () => {let reserved; try {reserved = sessions.tasks().reserveIdle(request.conversationId);} catch {throw new CatalogCommandError('Busy');} using reservation = reserved; if ((await catalog.read(request.conversationId, null)).archived) throw new CatalogCommandError('Conflict'); let snapshot; try {snapshot = await catalog.exportSnapshot(request.conversationId);} catch {throw new CatalogCommandError('Unavailable');} if (snapshot.turns.some(turn => turn.outcome === null)) throw new CatalogCommandError('Busy'); const guard = await store.connection(); try {return await changeIn(guard.raw, request, snapshot.watermark, store.manuscriptDirectory());} finally {await guard.close();}})(); return worker;
}
