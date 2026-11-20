import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original agent/reading_sources.rs, c54f796: read-only restoration from the frozen turn snapshot.
import {defineSerde, normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionInputSerde, validateSubmissionInputWithImageReferences, type SubmissionInput, type SubmissionImageReference} from '@research-assistant/agent-core/submission';
import {isNilUuid, rustTrim, hasControl} from '@research-assistant/agent-core/primitives';
import {Failure} from '../ai/structured-resource-validation/flow.mts';
import * as agentPreview from '../ai/paper-context/agent-preview.mts';
import {SourceLocationSerde} from '../ai/paper-reading-contracts.wire.mts';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {readImageManifest} from './repository/submissions.mts';
export interface Request {conversationId: string; paperId: string; turnId: string}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, turnId: {shape: {kind: 'uuid'}}}});
const MESSAGES = {InvalidInput: 'invalid paper source request', Unbound: 'paper turn is not bound to this paper', NotFound: 'paper turn source snapshot was not found', Conflict: 'paper turn source snapshot changed', Unavailable: 'paper turn sources are unavailable'} as const;
export class Error extends globalThis.Error {constructor(readonly kind: keyof typeof MESSAGES) {super(MESSAGES[kind]); this.name = 'ReadingSourcesError';} toJSON(): string {return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);}}
export const ErrorSerde = defineSerde<Error>({kind: 'transform', shape: {kind: 'enum', variants: Object.keys(MESSAGES).map(name => ({name: name.slice(0, 1).toLowerCase() + name.slice(1), shape: {kind: 'unit'}, unit: true}))}, decode: value => new Error((String(value).slice(0, 1).toUpperCase() + String(value).slice(1)) as keyof typeof MESSAGES), encode: value => (value as Error).toJSON()});
export interface Response {schemaVersion: number; conversationId: string; paperId: string; turnId: string; sources: agentPreview.SourceLocation[]; retrievalTraceId: string | null}
export const ResponseSerde = defineSerde<Response>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, turnId: {shape: {kind: 'uuid'}}, sources: {shape: {kind: 'array', item: SourceLocationSerde.shape}}, retrievalTraceId: {shape: {kind: 'option', item: {kind: 'string'}}}}});
export interface Scope {requestId: string; snapshotId: string; contextHash: string; input: SubmissionInput; inputJson: string; images: readonly SubmissionImageReference[]}
export class SourceCapture {
  constructor(readonly scope: Scope, readonly allowed: Set<string>, readonly imageSourceRows: readonly string[], readonly retrievalTraceId: string | null) {}
  snapshotRequest(request: Request): agentPreview.Request {return {paperId: request.paperId, snapshotId: this.scope.snapshotId, expectedContextHash: this.scope.contextHash};}
}
export const agentReadPaperTurnSources = (store: AppStore, request: Request): Promise<Response> => read(store, request);
export async function read(store: AppStore, request: Request): Promise<Response> {
  try {validateRequest(request);} catch (cause) {if (!(cause instanceof Error)) throw cause; throw cause.toJSON();}
  const binding = store.nativeNoteTrace(); if (binding !== null) try {const result = await binding.service.readPaperTurnSources(store, binding.packageKey, request); if ('Err' in result) throw result.Err; return result.Ok;} catch (cause) {if (cause !== null && typeof cause === 'object' && !Array.isArray(cause)) {Object.assign(cause, {conversationId: request.conversationId, turnId: request.turnId, paperId: request.paperId});} throw cause;}
  try {const guard = await store.connection(); try {let capture; try {capture = await captureSources(guard.raw, request);} catch (cause) {throw cause instanceof Failure ? cause.error : cause;} let source; try {source = store.requirePaperReadingSource();} catch {throw new Error('Unavailable');} let sources; try {sources = await agentPreview.materializeSourceLocations(source, guard.raw, request.paperId, capture.scope.snapshotId, capture.scope.contextHash, capture.allowed);} catch (cause) {throw previewError(cause);} return sourceResponse(request, capture, sources);} finally {await guard.close();}} catch (cause) {throw cause instanceof Error ? cause.toJSON() : new Error('Unavailable').toJSON();}
}
export async function captureSources(db: Connection, request: Request): Promise<SourceCapture> {
  const scope = await readScope(db, request); let allowed: Set<string>, trace; try {[allowed, trace] = validateInput(scope, request);} catch (cause) {throw Failure.original(cause);} let rows; try {rows = await db.all('select source_id from agent_submission_images where conversation_id=?1 and request_id=?2', [request.conversationId, scope.requestId]);} catch (cause) {throw captureSqlError(cause);} const images: string[] = []; for (const row of rows) {if (typeof row.source_id !== 'string') throw captureSqlError(new globalThis.Error('invalid source id SQL type')); allowed.add(row.source_id); images.push(row.source_id);} return new SourceCapture(scope, allowed, images, trace);
}
export function validateCaptureIds(capture: SourceCapture): void {try {agentPreview.validateSourceLocationIds(capture.allowed);} catch (cause) {throw previewError(cause);}}
export function completeSources(request: Request, capture: SourceCapture, preview: agentPreview.Preview): Response {let sources; try {sources = agentPreview.sourceLocationsFromPreview(preview, capture.allowed);} catch (cause) {throw previewError(cause);} return sourceResponse(request, capture, sources);}
function sourceResponse(request: Request, capture: SourceCapture, sources: agentPreview.SourceLocation[]): Response {return {schemaVersion: 1, conversationId: request.conversationId, paperId: request.paperId, turnId: request.turnId, sources, retrievalTraceId: capture.retrievalTraceId};}
export function validateRequest(request: Request): void {if (isNilUuid(request.conversationId) || isNilUuid(request.turnId) || rustTrim(request.paperId) === '' || Buffer.byteLength(request.paperId) > 1024 || hasControl(request.paperId)) throw new Error('InvalidInput');}
function captureSqlError(cause: unknown): Failure<Error> {return Failure.sql(new Error('Unavailable'), 'source-read', cause);}
export async function readScope(db: Connection, request: Request): Promise<Scope> {
  let binding; try {binding = (await db.get("select exists(select 1 from agent_conversation_bindings b join bibliographic_items p on p.id=b.resource_id where b.conversation_id=?1 and b.resource_kind='paper' and b.resource_id=?2 and p.trashed_at is null) as bound", [request.conversationId, request.paperId]))?.bound;} catch (cause) {throw captureSqlError(cause);} if (!Boolean(binding)) throw Failure.original(new Error('Unbound'));
  let raw; try {raw = await db.get('select s.request_id,p.paper_context_snapshot_id,p.context_hash,s.input_json\n             from agent_submissions s join agent_paper_submission_scopes p\n             on p.conversation_id=s.conversation_id and p.request_id=s.request_id and p.turn_id=s.turn_id\n             where s.conversation_id=?1 and s.turn_id=?2 and p.paper_id=?3 and s.schema_version=1', [request.conversationId, request.turnId, request.paperId]);} catch (cause) {throw captureSqlError(cause);} if (raw === undefined) throw Failure.original(new Error('NotFound'));
  let requestId; try {requestId = normalizeUuid(String(raw.request_id));} catch {throw Failure.original(new Error('Unavailable'));} let images; try {images = await readImageManifest(db, request.conversationId, requestId);} catch {throw Failure.original(new Error('Unavailable'));} let input; try {if (typeof raw.input_json !== 'string' || typeof raw.paper_context_snapshot_id !== 'string' || typeof raw.context_hash !== 'string') throw new Error('Unavailable'); input = SubmissionInputSerde.decode(Buffer.from(raw.input_json));} catch {throw Failure.original(new Error('Unavailable'));}
  return {requestId, snapshotId: raw.paper_context_snapshot_id, contextHash: raw.context_hash, input, inputJson: raw.input_json, images};
}
export function validateInput(scope: Scope, request: Request): readonly [Set<string>, string | null] {
  try {validateSubmissionInputWithImageReferences(scope.input, scope.images);} catch {throw new Error('Unavailable');} const sources = new Set<string>(); let retrieval: string | null = null;
  for (const source of scope.input.context) {let anchor; try {if (source.anchor === null) throw new Error('Unavailable'); anchor = decodeJsonValue(Buffer.from(source.anchor));} catch {throw new Error('Unavailable');} const same = source.resourceId === request.paperId && isJsonObject(anchor) && anchor.paperId === request.paperId && anchor.snapshotId === scope.snapshotId;
    if (source.kind === 'paper') {if (source.revision !== scope.contextHash || !same || sources.has(source.sourceId)) throw new Error('Unbound'); sources.add(source.sourceId);}
    else if (source.kind === 'retrieval') {const trace = isJsonObject(anchor) ? anchor.traceId : undefined; if (typeof trace !== 'string' || !same || source.revision !== 'trace:' + trace || source.sourceId !== 'retrieval:' + trace || retrieval !== null) throw new Error('Unbound'); retrieval = trace;}
    else throw new Error('Unbound');
  } return [sources, retrieval];
}
export function previewError(error: unknown): Error {const name = typeof error === 'string' ? error : error instanceof globalThis.Error && 'kind' in error ? String(error.kind) : ''; return new Error(name === 'InvalidInput' || name === 'invalidInput' ? 'InvalidInput' : name === 'Conflict' || name === 'conflict' ? 'Conflict' : 'Unavailable');}
