// Original core/hbs_commands.rs. Production IPC addresses only real Notes and structured resources.
import {normalizeUuid, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeCanonicalJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from './storage/app-store.mts';
import {CommitSerde, type Commit} from './hbs-storage.mts';
import {message} from './hbs-storage/boundary.mts';
import * as preservation from './hbs-storage/preservation.mts';
import {readHbsForSession} from './notes/session-assets.mts';
import {HbsOperationError, NativeFailureSerde, type NativeFailure} from './runtime-plugins/literature-hbs/failure.mts';
import type {LiteratureTraceService} from './runtime-plugins/literature-trace/service.mts';
import {structuredHbs} from './runtime-plugins/literature-trace/service/structured-hbs.mts';
import {OwnedTask} from './runtime-plugins/native/owned-task.mts';
import * as staticOperations from './hbs-commands/static-operations.mts';
export class CommandError extends Error {
  private constructor(readonly code: string, cause: string, readonly requestId: string | null, readonly nativeFailure: NativeFailure | null) {super(cause); this.name = 'HbsCommandError';}
  static fromCause(cause: string, request: string | null): CommandError {const prefix = cause.split('：')[0]!, code = /^MODEL_[A-Z_]*$/u.test(prefix) ? prefix : 'MODEL_STORAGE_ERROR'; return new CommandError(code, cause, request, null);}
  static fromOperation(cause: HbsOperationError, request: string | null): CommandError {const [message, nativeFailure] = cause.intoWire(), error = this.fromCause(message, request); return new CommandError(error.code, message, request, nativeFailure);}
  toJSON(): JsonValue {return {code: this.code, message: this.message, ...(this.requestId === null ? {} : {requestId: this.requestId}), ...(this.nativeFailure === null ? {} : {nativeFailure: decodeJsonValue(NativeFailureSerde.encode(this.nativeFailure))})};}
}
export function identity(kind: string, resource: string): void {if (kind !== 'note' && kind !== 'structured') throw 'MODEL_INVALID_KIND：仅允许笔记与结构化资源'; try {normalizeUuid(resource);} catch {throw 'MODEL_INVALID_RESOURCE：资源身份无效';}}
function bounded<T>(value: T, serde?: Serde<T>): void {const bytes = serde === undefined ? encodeCanonicalJsonValue(value as JsonValue) : serde.encode(value); if (bytes.byteLength > 64 * 1024 * 1024) throw 'MODEL_REQUEST_TOO_LARGE：请求超过容量限制';}
export async function hbsReadDocument(store: AppStore, kind: string, resourceId: string): Promise<JsonValue> {try {identity(kind, resourceId); return await readHbsForSession(store, kind, resourceId, 'Document');} catch (cause) {throw CommandError.fromCause(message(cause), null);}}
export async function hbsCommitDocument(store: AppStore, service: LiteratureTraceService, kind: string, resourceId: string, request: Commit): Promise<JsonValue> {
  const requestId = request.id; try {identity(kind, resourceId); bounded(request, CommitSerde);} catch (cause) {throw CommandError.fromCause(message(cause), requestId);}
  if (staticPath(store, kind)) return staticWorker(() => staticOperations.commit(store.clone(), kind, resourceId, structuredClone(request)), requestId);
  try {return await structuredHbs(service, store.clone(), resourceId, {kind: 'commit', value: request}) as JsonValue;} catch (cause) {throw CommandError.fromOperation(cause as HbsOperationError, requestId);}
}
export async function hbsReadPreservation(store: AppStore, service: LiteratureTraceService, kind: string, resourceId: string): Promise<JsonValue> {
  try {identity(kind, resourceId);} catch (cause) {throw CommandError.fromCause(message(cause), null);}
  if (staticPath(store, kind)) return staticWorker(() => readHbsForSession(store.clone(), kind, resourceId, 'Preservation'), null);
  try {return await structuredHbs(service, store.clone(), resourceId, {kind: 'readPreservation'}) as JsonValue;} catch (cause) {throw CommandError.fromOperation(cause as HbsOperationError, null);}
}
export async function hbsSavePreservation(store: AppStore, service: LiteratureTraceService, kind: string, resourceId: string, checkpoint: JsonValue): Promise<JsonValue> {
  try {identity(kind, resourceId); bounded(checkpoint);} catch (cause) {throw CommandError.fromCause(message(cause), null);}
  if (staticPath(store, kind)) return staticWorker(async () => {const source = store.clone(), db = await source.connection(); try {return await preservation.save(source.generationPolicySource() ?? null, source.paperReadingSource() ?? null, db.raw, kind, resourceId, structuredClone(checkpoint));} finally {await db.close();}}, null);
  try {return await structuredHbs(service, store.clone(), resourceId, {kind: 'savePreservation', value: checkpoint}) as JsonValue;} catch (cause) {throw CommandError.fromOperation(cause as HbsOperationError, null);}
}
function staticPath(store: AppStore, kind: string): boolean {return kind !== 'structured' || store.generationPolicySource() != null || store.paperReadingSource() != null;}
export function staticWorkerFailure(request: string | null): CommandError {return CommandError.fromCause('MODEL_STORAGE_ERROR：Core HBS 工作线程未能确认结算；原请求与内容已保留。', request);}
async function staticWorker<T>(operation: () => Promise<T>, request: string | null): Promise<T> {let result; try {result = await new OwnedTask(async () => {try {return {Ok: await operation()};} catch (cause) {return {Err: message(cause)};}}).take();} catch {throw staticWorkerFailure(request);} if ('Err' in result) throw CommandError.fromCause(result.Err!, request); return result.Ok!;}
