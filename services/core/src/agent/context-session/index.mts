// Original core/agent/context_session/mod.rs, c54f796: conversation-owned frozen context orchestration.
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AgentModelSelection as ModelSelection, AgentModelResolver} from '../../ai/agent-configuration.mts';
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import {read as readSubmission} from '../repository/submissions.mts';
import type {RetrievalSelection} from '../retrieval-context.mts';
import type {Confirmation} from '../queue-contract.mts';
import {ContextCatalogFailure, ContextCatalogReadError} from '../context-catalog.mts';
import * as catalog from './catalog.mts';
import * as sources from './sources.mts';
import * as queue from './queue.mts';
import * as recommendation from './recommendation.mts';
import {materializeIn, materializeWithContext} from './preparation.mts';
export {materializeIn, materializeWithContext};
export * as configuration from './configuration.mts'; export * as groupScope from './group-scope.mts'; export * as permissions from './permissions.mts'; export * as prepareStatus from './prepare-status.mts'; export * as queue from './queue.mts'; export * as recommendation from './recommendation.mts'; export * as references from './references.mts'; export * as resourceGrants from './resource-grants.mts'; export * as resourceTools from './resource-tools.mts'; export * as sources from './sources.mts'; export * as start from './start.mts'; export * as steering from './steering.mts'; export * as structured from './structured.mts'; export * as workspace from './workspace.mts';
const MESSAGES = {InvalidInput: 'invalid context request', ConversationUnavailable: 'independent conversation unavailable', SourceUnavailable: 'selected source unavailable or changed', PaperNotIndexed: 'open the PDF and finish text indexing before adding it', PaperNotParsed: 'the selected PDF version needs a successful Docling parse', PaperParseFailed: 'automatic Docling preparation failed for the selected PDF; check the local Docling service and retry', Budget: 'selected context exceeds budget', ModelUnavailable: 'model configuration unavailable', ConfirmationMismatch: 'confirmed snapshot does not match', Unavailable: 'context submission unavailable', TaskObservationUnavailable: 'the original task owner is not available for observation', QueueAdmissionUnknown: 'queue admission outcome unknown'} as const;
export class Error extends globalThis.Error {
  constructor(readonly kind: keyof typeof MESSAGES | 'NoteTextViewUnstable' | 'NativeCatalogUnavailable', readonly detail?: unknown) {const fields = detail as {page_id?: string; request_id?: string} | undefined; super(kind === 'NoteTextViewUnstable' ? `MODEL_NOTE_TEXT_VIEW_UNSTABLE: note text encoding cannot round-trip; page=${fields?.page_id}; request=${fields?.request_id}; preserve editor content; this is not a resource-change error` : kind === 'NativeCatalogUnavailable' ? String(detail) : MESSAGES[kind]);}
  static fromCatalog(error: ContextCatalogReadError): Error {return error.kind === 'Native' ? new Error('NativeCatalogUnavailable', error.original) : new Error(error.kind === 'SourceUnavailable' ? 'SourceUnavailable' : 'Unavailable');}
  toWire(): unknown {if (this.kind === 'NativeCatalogUnavailable') {if(this.detail instanceof ContextCatalogFailure){const fields=this.detail.toJSON();return {...fields,...(fields.resourceVersion===undefined?{}:{resourceVersion:BigInt(fields.resourceVersion)}),...(fields.sqliteExtendedCode===undefined?{}:{sqliteExtendedCode:BigInt(fields.sqliteExtendedCode)})};}return this.detail;} const name = this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1); return this.kind === 'NoteTextViewUnstable' || this.kind === 'QueueAdmissionUnknown' ? {[name]: this.detail} : name;}
}
export interface PrepareRequest {conversationId: string; requestId: string; text: string; userInput: readonly import('@research-assistant/agent-api').UserInput[]; resources: sources.Resource[]; retrieval: RetrievalSelection | null; model: ModelSelection | null; queue: Confirmation | null}
export interface Receipt {conversationId: string; requestId: string}
export interface Preview {schemaVersion: number; conversationId: string; requestId: string; turnId: string; contextSnapshotId: string; input: SubmissionInput; queue: Confirmation | null}
export function preview(record: SubmissionRecord): Preview {return {schemaVersion: 1, conversationId: record.conversation_id, requestId: record.request_id, turnId: record.turn_id, contextSnapshotId: record.context_snapshot_id, input: record.input, queue: null};}
export async function checkConversation(db: Connection, id: string): Promise<void> {let row; try {row = await db.get("select exists(select 1 from agent_conversations c where c.id=?1 and c.archived=0 and not exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind='manuscript')) as allowed", [id]);} catch {throw new Error('Unavailable');} if (isNilUuid(id) || !Boolean(row?.allowed)) throw new Error('ConversationUnavailable');}
export const agentSearchContextResources = (store: AppStore, query: string): Promise<sources.Selection[]> => searchResources(store, query);
export async function searchResources(store: AppStore, query: string): Promise<sources.Selection[]> {const guard = await store.connection(); try {return await sources.search(guard.raw, query);} finally {await guard.close();}}
export const agentSearchContextCatalog = (store: AppStore, query: string): Promise<sources.Selection[]> => searchCatalog(store, query);
export async function searchCatalog(store: AppStore, query: string): Promise<sources.Selection[]> {
  try{
  const note = store.nativeNoteTrace(), writing = store.nativeWritingContext(); if ((note !== null || writing !== null) && Buffer.byteLength(query) > 512) throw new Error('InvalidInput');
  const papers = note === null ? null : await note.service.contextCatalogResources(note.packageKey), manuscripts = writing === null ? null : await writing.contextCatalogResources();
  const guard = await store.connection(); try {const source = store.contextCatalogSource(); if (manuscripts !== null) return await catalog.searchWithReaders(guard.raw, query, papers ?? (source.searchPapers === null ? null : source), manuscripts); return await (papers === null ? catalog.search(source, guard.raw, query, store.writingResourceSource()) : catalog.searchWithPapers(source, guard.raw, query, store.writingResourceSource(), papers));} finally {await guard.close();}

  }catch(cause){if(cause instanceof ContextCatalogReadError)throw Error.fromCatalog(cause);throw cause;}
}
export interface Conversation {conversationId: string; title: string}
export const agentRecommendContext = (store: AppStore, candidate: sources.Selection): Promise<sources.Selection> => recommendation.recommend(store, candidate);
export const agentListContextConversations = (store: AppStore): Promise<Conversation[]> => listConversations(store);
export async function listConversations(store: AppStore): Promise<Conversation[]> {const guard = await store.connection(); try {const rows = await guard.raw.all("select id,title from agent_conversations c where archived=0 and not exists(select 1 from agent_paper_analysis_bindings internal where internal.conversation_id=c.id) and not exists(select 1 from agent_legacy_ai_run_bindings internal where internal.conversation_id=c.id) and not exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id) order by updated_at desc,id limit 500"); return rows.map(row => ({conversationId: String(row.id), title: String(row.title)}));} catch {throw new Error('Unavailable');} finally {await guard.close();}}
export const agentPrepareContextSubmission = (store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> => prepareContext(store, models, request);
export async function prepareContext(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> {if (isNilUuid(request.requestId) || rustTrim(request.text) === '' || Buffer.byteLength(request.text) > 1_048_576 || request.resources.length > 32) throw new Error('InvalidInput'); let model; try {model = await models.prepare('General', request.model);} catch {throw new Error('ModelUnavailable');} const identity = model.identity(), reasoning = model.reasoningEffort(), tier = model.serviceTier(), guard = await store.connection(); try {const db = guard.raw; await db.exec('BEGIN IMMEDIATE'); try {const result = await materializeIn(db, store, request, [identity, reasoning, tier]); await db.exec('COMMIT'); return result;} finally {if (db.inTransaction) await db.exec('ROLLBACK');}} finally {await guard.close();}}
export async function restore(store: AppStore, receipt: Receipt): Promise<SubmissionRecord> {const guard = await store.connection(); try {await checkConversation(guard.raw, receipt.conversationId); let saved; try {saved = await readSubmission(guard.raw, receipt.conversationId, receipt.requestId);} catch {throw new Error('Unavailable');} if (saved === null) throw new Error('Unavailable'); return saved;} finally {await guard.close();}}
export const agentRestoreContextSubmission = (store: AppStore, request: Receipt): Promise<Preview> => restoreContext(store, request);
export async function restoreContext(store: AppStore, request: Receipt): Promise<Preview> {const record = await restore(store, request), guard = await store.connection(); try {return await queue.restorePreview(guard, record);} finally {await guard.close();}}
// Same original closed input/output Serde contracts; optional output queue is omitted.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {UserInputSerde, SubmissionInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {AgentModelSelectionSerde} from '../../ai/agent-configuration.wire.mts';
import {RetrievalSelectionSerde} from '../retrieval-context.mts';
import {ConfirmationSerde} from '../queue-contract.mts';
export const PrepareRequestSerde = defineSerde<PrepareRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, text: {shape: {kind: 'string'}}, userInput: {shape: {kind: 'array', item: UserInputSerde.shape}, default: []}, resources: {shape: {kind: 'array', item: sources.ResourceSerde.shape}}, retrieval: {shape: {kind: 'option', item: RetrievalSelectionSerde.shape}}, model: {shape: {kind: 'option', item: AgentModelSelectionSerde.shape}}, queue: {shape: {kind: 'option', item: ConfirmationSerde.shape}}}});
export const ReceiptSerde = defineSerde<Receipt>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}}});
export const PreviewSerde = defineSerde<Preview>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}, input: {shape: SubmissionInputSerde.shape}, queue: {shape: {kind: 'option', item: ConfirmationSerde.shape}, skipNone: true}}});
export const ConversationSerde = defineSerde<Conversation>({kind: 'struct', denyUnknown: false, fields: {conversationId: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}}}});
