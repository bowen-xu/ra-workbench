// Original core/agent/context_session/mod.rs, c54f796: conversation-owned frozen context orchestration.
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AgentModelResolver} from '../../ai/agent-configuration.mts';
import {ModelSelectionSerde, toAgentModelSelection, type ModelSelection} from '../model/selection.mts';
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import {read as readSubmission} from '../repository/submissions.mts';
import type {RetrievalSelection} from '../retrieval-context.mts';
import type {Confirmation} from '../queue-contract.mts';
import {paperCatalogReader, ContextCatalogReadError} from '../context-catalog.mts';
import * as catalog from './catalog.mts';
import * as sources from './sources.mts';
import * as queue from './queue.mts';
import * as recommendation from './recommendation.mts';
import {materializeIn, materializeWithContext} from './preparation.mts';
import {askSearch} from './sources/search-questions.mts';
import {askCatalogSearch} from './catalog-questions.mts';
import {observePreparationLabels} from './label-questions.mts';
import {observeInventory, type InventoryAnswers} from './inventory-questions.mts';
import {observeOwnership, type OwnershipAnswers} from './ownership-questions.mts';
import {supportsNoteAccess} from './group-scope.mts';
export {materializeIn, materializeWithContext};
export * as configuration from './configuration.mts'; export * as groupScope from './group-scope.mts'; export * as permissions from './permissions.mts'; export * as prepareStatus from './prepare-status.mts'; export * as queue from './queue.mts'; export * as recommendation from './recommendation.mts'; export * as references from './references.mts'; export * as resourceGrants from './resource-grants.mts'; export * as resourceTools from './resource-tools.mts'; export * as sources from './sources.mts'; export * as start from './start.mts'; export * as steering from './steering.mts'; export * as structured from './structured.mts'; export * as workspace from './workspace.mts';
import {Error} from './error.mts';
export {Error} from './error.mts';
export interface PrepareRequest {conversationId: string; requestId: string; text: string; userInput: readonly import('@research-assistant/agent-api').UserInput[]; resources: sources.Resource[]; retrieval: RetrievalSelection | null; model: ModelSelection | null; queue: Confirmation | null}
export async function observePreparationInventory(store: AppStore, request: Pick<PrepareRequest, 'resources' | 'userInput'>): Promise<InventoryAnswers | undefined> {
  if (request.resources.length > 32 || !request.resources.some(resource => resource.kind === 'note') && !request.userInput.some(item => item.type === 'mention' && item.target.kind === 'file')) return undefined;
  return observeInventory(store, request.resources.filter(supportsNoteAccess));
}
export async function observePreparationOwnership(store: AppStore, request: Pick<PrepareRequest, 'resources' | 'userInput'>): Promise<OwnershipAnswers | undefined> {
  if (request.resources.length > 32) return undefined;
  const extraNoteIds: string[] = [];
  for (const item of request.userInput) {
    if (item.type === 'mention' && item.target.kind === 'file' && item.target.sourceId.startsWith('context:')) {
      try {const decoded = sources.ResourceSerde.decode(Buffer.from(item.target.sourceId.slice(8))); if (decoded.kind === 'note') extraNoteIds.push(decoded.resourceId);} catch {}
    }
  }
  return observeOwnership(store, request.resources, extraNoteIds);
}
export interface Receipt {conversationId: string; requestId: string}
export interface Preview {schemaVersion: number; conversationId: string; requestId: string; turnId: string; contextSnapshotId: string; input: SubmissionInput; queue: Confirmation | null}
export function preview(record: SubmissionRecord): Preview {return {schemaVersion: 1, conversationId: record.conversation_id, requestId: record.request_id, turnId: record.turn_id, contextSnapshotId: record.context_snapshot_id, input: record.input, queue: null};}
export async function checkConversation(db: Connection, id: string): Promise<void> {let row; try {row = await db.get("select exists(select 1 from agent_conversations c where c.id=?1 and c.archived=0 and not exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind='manuscript')) as allowed", [id]);} catch {throw new Error('Unavailable');} if (isNilUuid(id) || !Boolean(row?.allowed)) throw new Error('ConversationUnavailable');}
export const agentSearchContextResources = (store: AppStore, query: string): Promise<sources.Selection[]> => searchResources(store, query);
/** The kinds a package declares a search for are asked before the connection; the rest is Core's own read. */
export async function searchResources(store: AppStore, query: string): Promise<sources.Selection[]> {const answered = await askSearch(store, query); const guard = await store.connection(); try {return await sources.search(guard.raw, query, answered);} finally {await guard.close();}}
export const agentSearchContextCatalog = (store: AppStore, query: string): Promise<sources.Selection[]> => searchCatalog(store, query);
export async function searchCatalog(store: AppStore, query: string): Promise<sources.Selection[]> {
  try{
  const answered = await askCatalogSearch(store, query);
  const note = answered?.primaryGroups !== undefined ? null : store.nativeNoteTrace(), writing = answered?.directoryGroups !== undefined ? null : store.nativeWritingContext(); if ((note !== null || writing !== null) && Buffer.byteLength(query) > 512) throw new Error('InvalidInput');
  const papers = note === null ? null : await note.service.contextCatalogResources(note.packageKey), manuscripts = writing === null ? null : await writing.contextCatalogResources();
  const guard = await store.connection(); try {const source = store.contextCatalogSource(); if (manuscripts !== null) return await catalog.searchWithReaders(guard.raw, query, papers ?? (source.searchPapers === null ? null : paperCatalogReader(source)), manuscripts, answered); return await (papers === null ? catalog.search(source, guard.raw, query, store.writingResourceSource(), answered) : catalog.searchWithPapers(source, guard.raw, query, store.writingResourceSource(), papers, answered));} finally {await guard.close();}

  }catch(cause){if(cause instanceof ContextCatalogReadError)throw Error.fromCatalog(cause);throw cause;}
}
export interface Conversation {conversationId: string; title: string}
export const agentRecommendContext = (store: AppStore, candidate: sources.Selection): Promise<sources.Selection> => recommendation.recommend(store, candidate);
export const agentListContextConversations = (store: AppStore): Promise<Conversation[]> => listConversations(store);
export async function listConversations(store: AppStore): Promise<Conversation[]> {const guard = await store.connection(); try {const rows = await guard.raw.all("select id,title from agent_conversations c where archived=0 and not exists(select 1 from agent_paper_analysis_bindings internal where internal.conversation_id=c.id) and not exists(select 1 from agent_legacy_ai_run_bindings internal where internal.conversation_id=c.id) and not exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id) order by updated_at desc,id limit 500"); return rows.map(row => ({conversationId: String(row.id), title: String(row.title)}));} catch {throw new Error('Unavailable');} finally {await guard.close();}}
export const agentPrepareContextSubmission = (store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> => prepareContext(store, models, request);
export async function prepareContext(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> {
  if (isNilUuid(request.requestId) || rustTrim(request.text) === '' || Buffer.byteLength(request.text) > 1_048_576 || request.resources.length > 32) throw new Error('InvalidInput');
  let captured = true;
  try {request = PrepareRequestSerde.decode(PrepareRequestSerde.encode(request));} catch {captured = false;}
  let model; try {model = await models.prepare('General', request.model === null ? null : toAgentModelSelection(request.model));} catch {throw new Error('ModelUnavailable');}
  const identity = model.identity(), reasoning = model.reasoningEffort(), tier = model.serviceTier();
  const labels = captured ? await observePreparationLabels(store, request.resources) : undefined;
  const inventories = captured ? await observePreparationInventory(store, request) : undefined;
  const ownership = captured ? await observePreparationOwnership(store, request) : undefined;
  const guard = await store.connection();
  try {
    const db = guard.raw; await db.exec('BEGIN IMMEDIATE');
    try {const result = await materializeIn(db, store, request, [identity, reasoning, tier], labels, inventories, ownership); await db.exec('COMMIT'); return result;}
    finally {if (db.inTransaction) await db.exec('ROLLBACK');}
  } finally {await guard.close();}
}
export async function restore(store: AppStore, receipt: Receipt): Promise<SubmissionRecord> {const guard = await store.connection(); try {await checkConversation(guard.raw, receipt.conversationId); let saved; try {saved = await readSubmission(guard.raw, receipt.conversationId, receipt.requestId);} catch {throw new Error('Unavailable');} if (saved === null) throw new Error('Unavailable'); return saved;} finally {await guard.close();}}
export const agentRestoreContextSubmission = (store: AppStore, request: Receipt): Promise<Preview> => restoreContext(store, request);
export async function restoreContext(store: AppStore, request: Receipt): Promise<Preview> {const record = await restore(store, request), guard = await store.connection(); try {return await queue.restorePreview(guard.raw, record);} finally {await guard.close();}}
// Same original closed input/output Serde contracts; optional output queue is omitted.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import {RetrievalSelectionSerde} from '../retrieval-context.mts';
import {ConfirmationSerde} from '../queue-contract.mts';
export const PrepareRequestSerde = defineSerde<PrepareRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, text: {shape: {kind: 'string'}}, userInput: {shape: {kind: 'array', item: UserInputSerde.shape}, default: []}, resources: {shape: {kind: 'array', item: sources.ResourceSerde.shape}}, retrieval: {shape: {kind: 'option', item: RetrievalSelectionSerde.shape}}, model: {shape: {kind: 'option', item: ModelSelectionSerde.shape}}, queue: {shape: {kind: 'option', item: ConfirmationSerde.shape}}}});
export const ReceiptSerde = defineSerde<Receipt>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}}});
export const PreviewSerde = defineSerde<Preview>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}, input: {shape: SubmissionInputSerde.shape}, queue: {shape: {kind: 'option', item: ConfirmationSerde.shape}, skipNone: true}}});
export const ConversationSerde = defineSerde<Conversation>({kind: 'struct', denyUnknown: false, fields: {conversationId: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}}}});
