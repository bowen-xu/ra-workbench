// Original commands.rs. Thin desktop boundary uses this same resource owner as Agent tools.
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import {observeConfigurationState} from '../agent/context-session/configuration.mts';
import {StorageError} from '../storage/error.mts';
import {AiError, AiCommandError, type AiFailureDetails} from '../ai/error.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import type {ExplicitReadingEvidence} from '../ai/structured-resource-validation/explicit.mts';
import {NativeHostError} from '../runtime-plugins/native/index.mts';
import {OwnedTask} from '../runtime-plugins/native/owned-task.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import * as nativeOperations from '../runtime-plugins/literature-trace/service/structured-hbs.mts';
import {ResourceOperationErrorSerde, type ResourceOperationError} from '../runtime-plugins/literature-hbs/operation.mts';
import {Error} from './index.mts';
import type {Resource, StartupImportDraft, StartupImportResult, WriteDraft, WriteResult, PatchDraft, ReviewDraft, HistoryDraft, AdoptionDraft, LegacyImportDraft} from './model.mts';
import * as repository from './repository.mts';
import * as drafts from './drafts.mts';
import * as reviewOwner from './review.mts';
import * as history from './history.mts';
import * as templates from './templates.mts';
import * as startup from './startup.mts';
import * as legacy from './legacy.mts';
import * as provenance from './provenance.mts';
import {SQL} from './original-sql.mts';
import {optional, optionalText} from './sql-values.mts';
export class CommandError extends globalThis.Error {
  private constructor(readonly value: {kind: 'Core'; code: string; message: string} | {kind: 'Native'; error: NativeHostError} | {kind: 'Resource'; error: ResourceOperationError}) {super(value.kind === 'Core' ? value.message : value.error.message); this.name = 'StructuredCommandError';}
  static core(code: string, message: string): CommandError {return new CommandError({kind: 'Core', code, message});}
  static native(error: NativeHostError): CommandError {return new CommandError({kind: 'Native', error});}
  static resource(error: ResourceOperationError): CommandError {return new CommandError({kind: 'Resource', error});}
  static from(cause: unknown): CommandError {
    if (cause instanceof CommandError) return cause; if (cause instanceof Error) return this.core(cause.commandCode(), cause.message); if (cause instanceof NativeHostError) return this.native(cause);
    if (cause instanceof AiError) {if (cause.kind === 'NativeWorkflow') return this.native((cause.detail as AiFailureDetails).failure!); return this.core(cause.code(), AiCommandError.from(cause).message);}
    if (cause instanceof StorageError) return cause.kind === 'QueryWorker' ? this.core('db_query_worker_failed', `结构化资源查询工作线程失败：${cause.cause instanceof globalThis.Error ? cause.cause.message : cause.cause ?? cause.message}`) : this.core('storage_error', '结构化资源存储不可用');
    throw cause;
  }
  toJSON(): JsonValue {if (this.value.kind === 'Native') return this.value.error.toJSON(); if (this.value.kind === 'Resource') return decodeJsonValue(ResourceOperationErrorSerde.encode(this.value.error)); return {code: this.value.code, message: this.value.message};}
}
export async function structuredResourceImportStartup(store: AppStore, service: LiteratureTraceService, draft: StartupImportDraft): Promise<StartupImportResult> {
  try {draft = structuredClone(draft); const observations = []; for (const context of draft.contexts) observations.push(await observeConfigurationState(store, context.state)); const inventories = observations.map(item => item.inventories); const source = store.paperReadingSource(); if (source != null) {const db = await store.connection(); try {return await startup.importStartup(source, db.raw, draft, store.writingResourceSource() ?? null, inventories, observations);} finally {await db.close();}} return await service.structuredStartup(store.sharedAgentConnection(), explicitKey(store), draft, store.writingResourceSource() ?? null, inventories, observations);} catch (cause) {throw CommandError.from(cause);}
}
export async function structuredListResources(store: AppStore, paperId: string | null): Promise<Resource[]> {
  try {return await store.query(async db => {if (paperId !== null) await repository.ensurePaperResources(db, paperId); const resources = await repository.list(db, paperId); for (const resource of resources) await attachLatestDraft(db, resource); return resources;});} catch (cause) {throw CommandError.from(cause);}
}
export async function structuredGetResource(store: AppStore, resourceId: string): Promise<Resource> {try {const db = await store.connection(); try {const resource = await repository.get(db.raw, resourceId); await attachLatestDraft(db.raw, resource); return resource;} finally {await db.close();}} catch (cause) {throw CommandError.from(cause);}}
export async function attachLatestDraft(db: Connection, resource: Resource): Promise<void> {const owner = await optional(db, SQL['commands.rs']![0]!, [resource.id], row => ({owner: optionalText(row, 0)})); if (owner !== null) resource.draft = await repository.getDraft(db, resource.id, owner.owner);}
export async function structuredGetResourceVersion(store: AppStore, resourceId: string, revision: bigint): Promise<Resource> {try {return await store.query(db => repository.getVersion(db, resourceId, revision));} catch (cause) {throw CommandError.from(cause);}}
export async function structuredCreateTemplate(store: AppStore, title: string, requestId: string, conversationId: string | null): Promise<Resource> {try {const db = await store.connection(); try {return await templates.createTemplate(db.raw, title, requestId, conversationId);} finally {await db.close();}} catch (cause) {throw CommandError.from(cause);}}
export async function structuredWriteResource(store: AppStore, service: LiteratureTraceService, draft: WriteDraft): Promise<WriteResult> {
  if (staticSources(store)) return staticWorker(async () => {const policy = store.requireGenerationPolicySource(), reading = store.requirePaperReadingSource(), db = await store.connection(); let result; try {result = await drafts.write(policy, reading, db.raw, draft);} finally {await db.close();} store.notifyStructuredResourceChanged(result.resource.id, result.resource.paperId ?? undefined); return result;});
  try {return await nativeOperations.writeResource(service, store, draft);} catch (cause) {throw CommandError.resource(cause as ResourceOperationError);}
}
export async function structuredPatchResource(store: AppStore, draft: PatchDraft): Promise<WriteResult> {
  try {const policy = store.requireGenerationPolicySource(), reading = store.requirePaperReadingSource(), db = await store.connection(); let result; try {result = await drafts.patch(policy, reading, db.raw, draft);} finally {await db.close();} store.notifyStructuredResourceChanged(result.resource.id, result.resource.paperId ?? undefined); return result;} catch (cause) {throw CommandError.from(cause);}
}
export async function structuredReviewResource(store: AppStore, service: LiteratureTraceService, draft: ReviewDraft): Promise<Resource> {
  if (staticSources(store)) return staticWorker(async () => {const policy = store.requireGenerationPolicySource(), reading = store.requirePaperReadingSource(), db = await store.connection(); let result; try {result = await reviewOwner.review(policy, reading, db.raw, draft);} finally {await db.close();} store.notifyStructuredResourceChanged(result.id, result.paperId ?? undefined); return result;});
  try {return await nativeOperations.reviewResource(service, store, draft);} catch (cause) {throw CommandError.resource(cause as ResourceOperationError);}
}
export async function structuredRestoreResourceHistory(store: AppStore, service: LiteratureTraceService, draft: HistoryDraft): Promise<Resource> {
  if (staticSources(store)) return staticWorker(async () => {const db = await store.connection(); try {const result = await history.restore(store.requireGenerationPolicySource(), store.requirePaperReadingSource(), db.raw, draft); await attachLatestDraft(db.raw, result); store.notifyStructuredResourceChanged(result.id, result.paperId ?? undefined); return result;} finally {await db.close();}});
  try {return await nativeOperations.restoreResourceHistory(service, store, draft);} catch (cause) {throw CommandError.resource(cause as ResourceOperationError);}
}
function unsettledReviewWorker(): CommandError {return CommandError.core('storage_error', '结构化资源工作线程未确认结算；原请求与内容已保留。');}
export async function structuredBindTemplate(store: AppStore, service: LiteratureTraceService, draft: AdoptionDraft): Promise<Resource> {
  if (staticSources(store)) return staticWorker(async () => {const policy = store.requireGenerationPolicySource(), reading = store.requirePaperReadingSource(), db = await store.connection(); let result; try {result = await templates.adoptTemplate(policy, reading, db.raw, draft);} finally {await db.close();} store.notifyStructuredResourceChanged(result.id, result.paperId ?? undefined); return result;});
  try {return await nativeOperations.bindResourceTemplate(service, store, draft);} catch (cause) {throw CommandError.resource(cause as ResourceOperationError);}
}
export async function structuredImportLegacy(store: AppStore, service: LiteratureTraceService, draft: LegacyImportDraft): Promise<Resource[]> {
  try {const reading = store.paperReadingSource(); if (reading != null) {const db = await store.connection(); try {return await legacy.importLegacy(reading, db.raw, draft);} finally {await db.close();}} return await service.structuredLegacy(store.sharedAgentConnection(), explicitKey(store), draft);} catch (cause) {throw CommandError.from(cause);}
}
export function sources(reading: PaperReadingSource, db: Connection, id: string): Promise<JsonValue> {return sourcesWithEvidence(reading, db, id);}
export async function sourcesWithEvidence(reading: ExplicitReadingEvidence, db: Connection, id: string): Promise<JsonValue> {return provenance.sources(reading, db, await repository.get(db, id));}
function explicitKey(store: AppStore): string | null {return store.nativeNoteTrace()?.packageKey ?? null;}
export async function structuredGetResourceSources(store: AppStore, service: LiteratureTraceService, resourceId: string): Promise<JsonValue> {
  try {const reading = store.paperReadingSource(); if (reading != null) return await store.query(db => sources(reading, db, resourceId)); return await service.structuredSources(store.sharedAgentConnection(), explicitKey(store), resourceId);} catch (cause) {throw CommandError.from(cause);}
}
function staticSources(store: AppStore): boolean {return store.generationPolicySource() != null || store.paperReadingSource() != null;}
async function staticWorker<T>(run: () => Promise<T>): Promise<T> {let result; try {result = await new OwnedTask(async () => {try {return {Ok: await run()};} catch (cause) {return {Err: CommandError.from(cause)};}}).take();} catch {throw unsettledReviewWorker();} if ('Err' in result) throw result.Err; return result.Ok!;}
