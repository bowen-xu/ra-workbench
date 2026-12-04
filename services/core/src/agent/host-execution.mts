// Original core/agent/host_execution.rs, c54f796. Reuses the existing workspace, shell and process owners.
import {randomUUID} from 'node:crypto';
import {defineSerde, readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {RunError} from '@research-assistant/agent-core/runner';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/index.mts';
import type {AgentSessionService} from './service.mts';
import type {HookWorkspaceHandle} from './compaction-hook-factory.mts';
import {registrationWithHooks as macRegistrationWithHooks} from './host-execution/execution.mts';
export interface HostSummary {conversationId: string; title: string; kind: string; resourceId: string; approved: boolean}
export const HostSummarySerde = defineSerde<HostSummary>({kind: 'struct', denyUnknown: false, fields: {conversationId: {shape: {kind: 'uuid'}}, title: {shape: {kind: 'string'}}, kind: {shape: {kind: 'string'}}, resourceId: {shape: {kind: 'string'}}, approved: {shape: {kind: 'bool'}}}});
const uuid = defineSerde<string>({kind: 'uuid'});
const grantsExist = "select exists(select 1 from sqlite_master where name='agent_host_shell_grants')";
function sqlBooleanValue(value: unknown): boolean {
  if (typeof value === 'bigint') return value !== 0n;
  if (typeof value === 'number' && Number.isInteger(value)) return value !== 0;
  throw new Error('InvalidSqlBoolean');
}
/** Original query_row::<bool> over the binding's actual row API. */
async function sqlBoolean(db: Connection, query: string, params: readonly string[] = []): Promise<boolean> {
  const row = await db.get(query, [...params]);
  if (row === undefined) throw new Error('QueryReturnedNoRows');
  return sqlBooleanValue(Object.values(row)[0]);
}
/** Text-only legacy readers can operate before the original shell-grant migration. */
export async function freezeGrantSql(db: Connection, record: SubmissionRecord): Promise<void> {
  if (!await sqlBoolean(db,grantsExist, [])) return;
  await db.run('insert or ignore into agent_turn_shell_grants(turn_id,grant_revision) select ?1,g.revision from agent_host_shell_grants g join agent_conversation_bindings b on b.conversation_id=g.conversation_id and b.resource_kind=g.host_kind and b.resource_id=g.resource_id where g.conversation_id=?2', [record.turn_id, record.conversation_id]);
}
export async function grant(db: Connection, record: SubmissionRecord): Promise<string | null> {
  let exists: boolean; try {exists = await sqlBoolean(db,grantsExist, []);} catch {throw new RunError('EventSink');}
  if (!exists) return null;
  let terminal: boolean;
  try {terminal = await sqlBoolean(db,"select exists(select 1 from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.type')='turnFinished')", [record.conversation_id, record.turn_id]);} catch {throw new RunError('EventSink');}
  if (terminal) return null;
  let current: {revision: string; host_kind: string; resource_id: string} | undefined;
  try {current = await db.get('select g.revision,g.host_kind,g.resource_id from agent_host_shell_grants g join agent_turn_shell_grants t on t.turn_id=?1 and t.grant_revision=g.revision join agent_conversation_bindings b on b.conversation_id=g.conversation_id and b.resource_kind=g.host_kind and b.resource_id=g.resource_id join agent_conversations c on c.id=g.conversation_id and c.archived=0 where g.conversation_id=?2', [record.turn_id, record.conversation_id]);} catch {throw new RunError('EventSink');}
  return current !== undefined && await targetExists(db, current.host_kind, current.resource_id) ? current.revision : null;
}
/** Whether the binding's target still exists, for the note kinds whose sessions Core
 * provides itself. A kind a package provides is not Core's to look up: the package
 * confirmed the scope of this request before Core took its connection, so the grant
 * stands. Core's writing host is never granted shell execution. */
async function targetExists(db: Connection, kind: string, id: string): Promise<boolean> {
  let query: string;
  switch (kind) {
    case 'note': query = "select exists(select 1 from note_pages p where p.id=?1 and p.status='active' and not exists(select 1 from reading_note_sources s where s.page_id=p.id))"; break;
    case 'readingNote': query = "select exists(select 1 from reading_note_sources s join note_pages p on p.id=s.page_id where s.block_id=?1 and p.status='active')"; break;
    default: return true;
  }
  try {return await sqlBoolean(db,query, [id]);} catch {throw new RunError('EventSink');}
}
export async function agentListExecutionHosts(store: AppStore): Promise<HostSummary[]> {
  let guard; try {guard = await store.connection();} catch {throw '无法读取授权';}
  try {
    let statement; try {statement = await guard.raw.prepare("select c.id,c.title,b.resource_kind,b.resource_id,exists(select 1 from agent_host_shell_grants g where g.conversation_id=c.id and g.host_kind=b.resource_kind and g.resource_id=b.resource_id) from agent_conversations c join agent_conversation_bindings b on b.conversation_id=c.id where c.archived=0 and b.resource_kind!='manuscript' order by c.updated_at desc limit 256");} catch {throw '无法读取授权';}
    try {
      let rows; try {rows = statement.iterate([]);} catch {throw '无法读取授权';}
      const result: HostSummary[] = [];
      try {for (;;) {
        let next; try {next = await rows.next();} catch {throw '无法读取授权';} if (next.done) break;
        let id: string, title: string, kind: string, resourceId: string, approved: boolean;
        try {
          const [rawId, rawTitle, rawKind, rawResource, rawApproved] = Object.values(next.value);
          if (typeof rawId !== 'string' || typeof rawTitle !== 'string' || typeof rawKind !== 'string' || typeof rawResource !== 'string') throw new Error('InvalidSqlText');
          id = rawId; title = rawTitle; kind = rawKind; resourceId = rawResource; approved = sqlBooleanValue(rawApproved);
        } catch {throw '无法读取授权';}
        try {id = readShape(uuid.shape, id) as string;} catch {throw '授权身份无效';}
        result.push({conversationId: id, title, kind, resourceId, approved});
      }} finally {await rows.return?.();}
      return result;
    } finally {await statement.finalize();}
  } finally {await guard.close();}
}
export async function agentSetHostShellAuthorization(store: AppStore, conversationId: string, approved: boolean): Promise<void> {
  let guard; try {guard = await store.connection();} catch {throw '无法保存授权';}
  try {
    const db = guard.raw;
    try {await db.exec('BEGIN DEFERRED');} catch {throw '无法保存授权';}
    try {
      let row: {resource_kind: string; resource_id: string};
      try {
        const found = await db.get("select b.resource_kind,b.resource_id from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where c.id=?1 and c.archived=0 and b.resource_kind!='manuscript'", [conversationId]);
        if (found === undefined || typeof found.resource_kind !== 'string' || typeof found.resource_id !== 'string') throw new Error('InvalidHostScope');
        row = {resource_kind: found.resource_kind, resource_id: found.resource_id};
      } catch {throw '对话授权范围无效';}
      let exists: boolean; try {exists = await targetExists(db, row.resource_kind, row.resource_id);} catch {throw '对话宿主已不可用';} if (!exists) throw '对话宿主已不可用';
      try {
        if (approved) await db.run('insert into agent_host_shell_grants(conversation_id,host_kind,resource_id,revision) values(?1,?2,?3,?4) on conflict(conversation_id) do update set host_kind=excluded.host_kind,resource_id=excluded.resource_id,revision=excluded.revision', [conversationId, row.resource_kind, row.resource_id, randomUUID()]);
        else await db.run('delete from agent_host_shell_grants where conversation_id=?1', [conversationId]);
      } catch {throw '无法保存授权';}
      try {await db.exec('COMMIT');} catch {throw '无法保存授权';}
    } catch (cause) {try {await db.exec('ROLLBACK');} catch {/* Original transaction drop cleanup. */} throw cause;}
  } finally {await guard.close();}
}
export interface HostTools {tools: OwnedToolRegistration; workspace: HookWorkspaceHandle}
export async function registrationWithHooks(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, existing: OwnedToolRegistration): Promise<HostTools> {
  if (process.platform === 'darwin') return macRegistrationWithHooks(store, record, sessions, existing);
  let guard; try {guard = await store.connection();} catch {throw new RunError('EventSink');}
  try {if (await grant(guard.raw, record) !== null) throw new RunError('ToolUnavailable');} finally {await guard.close();}
  return {tools: existing, workspace: null};
}
export async function registration(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, existing: OwnedToolRegistration): Promise<OwnedToolRegistration> {return (await registrationWithHooks(store, record, sessions, existing)).tools;}
