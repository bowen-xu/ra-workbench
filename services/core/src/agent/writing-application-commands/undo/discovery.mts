import {integer as sqlInteger} from '../../../storage/sql-values.mts';
// Original writing_application_commands/undo/discovery.rs: read-only discovery in one original SQL snapshot.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../../../storage/index.mts';
import type {Connection} from '../../../storage/connection.mts';
import {Flow} from '../../../ai/structured-resource-validation/flow.mts';
import {Error as CommandError} from '../../writing-workspace-commands.mts';
import type {CheckpointRecord} from '../../writing-checkpoint-contracts.mts';
import {WorkerRetention} from '../../repository/catalog/worker-retention.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type {ApplicationScope} from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import {ResponseSerde, type Response} from '../undo.mts';
import type {Scope} from '../../writing-application-commands.mts';
import * as native from '../native.mts';
import * as pendingSave from '../pending-save.mts';
export interface ListRequest {manuscriptId: string; after: bigint | null; limit: number}
export const ListRequestSerde = defineSerde<ListRequest>({kind: 'struct', denyUnknown: true, fields: {manuscriptId: {shape: {kind: 'uuid'}}, after: {shape: {kind: 'option', item: {kind: 'u64'}}}, limit: {shape: {kind: 'u8'}}}});
export interface Entry {id: bigint; undo: Response}
export const EntrySerde = defineSerde<Entry>({kind: 'struct', denyUnknown: false, fields: {id: {shape: {kind: 'u64'}}, undo: {shape: {kind: 'ref', resolve: () => ResponseSerde.shape}}}});
export interface Page {schemaVersion: number; manuscriptId: string; items: readonly Entry[]; nextCursor: bigint | null}
export const PageSerde = defineSerde<Page>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, manuscriptId: {shape: {kind: 'uuid'}}, items: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => EntrySerde.shape}}}, nextCursor: {shape: {kind: 'option', item: {kind: 'u64'}}}}});
export async function list(store: AppStore, request: ListRequest): Promise<Page> {
 if (request.manuscriptId === '00000000-0000-0000-0000-000000000000' || request.limit < 1 || request.limit > 64 || request.after !== null && (request.after === 0n || request.after > 9_007_199_254_740_991n)) throw new CommandError('InvalidInput');
 if (store.writingWorkspaceSource() === null) {const binding = store.nativeWritingContext(); if (binding !== null) return binding.listPendingUndos(store, request);}
 const retention = new WorkerRetention(); try {try {return await retention.spawn(async () => {try {return await listWithCheckpoints(store, request, async (db, scope, path) => {const read = store.writingCheckpointSource(); if (read === null) throw Flow.original(new CommandError('Conflict')); try {return await read(db, scope.manuscript, path);} catch {throw Flow.original(new CommandError('Conflict'));}});} catch (cause) {if (Flow.isStatic(cause, (value): value is CommandError => value instanceof CommandError)) throw cause.intoStatic(); throw cause;}});} catch (cause) {if (cause instanceof CommandError) throw cause; throw new CommandError('Unavailable');}} finally {await retention[Symbol.asyncDispose]();}
}
export async function listWithCheckpoints<P>(store: AppStore, request: ListRequest, readCheckpoint: (db: Connection, scope: ApplicationScope, path: string) => Promise<CheckpointRecord | null>): Promise<Page> {
 let db; try {db = await store.connection();} catch {throw Flow.original(new CommandError('Unavailable'));}
 try {try {await db.raw.exec('begin');} catch {throw Flow.original(new CommandError('Unavailable'));}
  try {
   let active; try {active = await db.raw.get(SQL_ACTIVE, [request.manuscriptId]);} catch {throw Flow.original(new CommandError('Unavailable'));} if (active === undefined || !Boolean(Object.values(active)[0])) throw Flow.original(new CommandError('Denied'));
   let rows; try {rows = await db.raw.all(SQL_DISCOVERY.replace("select u.rowid,u.operation_id,u.original_operation_id,c.id,c.conversation_id", "select u.rowid as row_id,u.operation_id as operation_id,u.original_operation_id as original_id,c.id as proposal_id,c.conversation_id as conversation_id"), [request.manuscriptId, request.after, request.limit + 1]);} catch {throw Flow.original(new CommandError('Unavailable'));}
   const more = rows.length > request.limit, items: Entry[] = [];
   for (const row of rows.slice(0, request.limit)) {const id = sqlInteger(row.row_id); if (id === 0n || id > 9_007_199_254_740_991n) throw Flow.original(new CommandError('Conflict')); const parse = (value: string): string => {try {return applications.uuid(value);} catch {throw Flow.original(new CommandError('Conflict'));}}; const undoId = parse(String(row.operation_id)); const scope: Scope = {manuscriptId: request.manuscriptId, conversationId: parse(String(row.conversation_id)), proposalId: parse(String(row.proposal_id)), operationId: parse(String(row.original_id))};
    let stored; try {stored = await undos.readIn(db.raw, {manuscript: scope.manuscriptId, conversation: scope.conversationId, proposal: scope.proposalId, operation: scope.operationId}, undoId);} catch (cause) {throw Flow.original(native.error(cause));} if (stored === null) throw Flow.original(new CommandError('Conflict')); await pendingSave.validateWith(db.raw, scope, stored.application, stored.changes, path => readCheckpoint(db.raw, {manuscript: scope.manuscriptId, conversation: scope.conversationId, proposal: scope.proposalId, operation: stored.application.operation_id}, path)); items.push({id, undo: {schemaVersion: 1, originalScope: {...scope}, undoId, result: native.project({...scope, operationId: undoId}, stored.application)}});
   }
   const result: Page = {schemaVersion: 1, manuscriptId: request.manuscriptId, items, nextCursor: more ? items.at(-1)?.id ?? null : null}; try {await db.raw.exec('commit');} catch {throw Flow.original(new CommandError('Unavailable'));} return result;
  } catch (cause) {if (cause instanceof Flow && cause.value.kind === 'need') {let rolledBack = false; try {await db.raw.exec('rollback'); rolledBack = !db.raw.inTransaction;} catch {} if (!rolledBack) {db.requireRecovery(); throw Flow.original(new CommandError('RecoveryRequired'));}} throw cause;} finally {if (db.raw.inTransaction) try {await db.raw.exec('rollback');} catch {}}
 } finally {await db.close();}
}
export async function agentListPendingWritingUndos(store: AppStore, request: ListRequest): Promise<Page> {if (process.platform !== 'darwin') throw new CommandError('UnsupportedPlatform'); return list(store, request);}
const SQL_ACTIVE = "select status='active' from manuscripts where id=?1";
const SQL_DISCOVERY = "select u.rowid,u.operation_id,u.original_operation_id,c.id,c.conversation_id\n             from agent_proposal_undos u\n             join agent_proposal_applications a on a.id=u.operation_id and a.direction='undo'\n             join agent_change_sets c on c.id=a.change_set_id\n             where c.manuscript_id=?1 and u.rowid>coalesce(?2,0)\n             and (a.status in ('prepared','applying','recovery_required') or\n               (a.status in ('applied','rolled_back') and exists (\n                 select 1 from agent_proposal_application_files f\n                 join writing_document_checkpoints p\n                   on p.manuscript_id=c.manuscript_id and p.relative_path=f.relative_path\n                 left join agent_editor_restorations r\n                   on r.application_id=f.application_id and r.relative_path=f.relative_path\n                 where f.application_id=a.id and f.target_kind='editor'\n                   and ((a.status='applied' and f.phase='acknowledged'\n                     and json_extract(p.checkpoint_json,'$.editorReceipt.operationId')=a.id)\n                   or (a.status='rolled_back' and f.phase='restored'\n                     and json_extract(p.checkpoint_json,'$.editorReceipt.operationId')=r.restore_id))\n                   and json_extract(p.checkpoint_json,'$.savedVersion') <\n                     coalesce(json_extract(p.checkpoint_json,'$.editorReceipt.stateVersion'),json_extract(p.checkpoint_json,'$.version'))\n               )))\n             order by u.rowid limit ?3";
