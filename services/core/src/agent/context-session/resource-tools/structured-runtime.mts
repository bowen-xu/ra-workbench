import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original resource_tools/structured_runtime.rs: Core authorization, original autocommit proof/result projection.
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ToolOutput} from '@research-assistant/agent-core/runner';
import type {ContextText, SubmissionRecord} from '@research-assistant/agent-core/submission';
import {object} from '@research-assistant/agent-core/text-patch/address';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Failure, FailureCause} from '../../../ai/structured-resource-validation/flow.mts';
import {SafeDatabaseError} from '../../../runtime-plugins/native/safe-database-error.mts';
import {SourceReadError} from '../../../runtime-plugins/literature-trace/service.mts';
import type {Connection} from '../../../storage/connection.mts';
import type {AppStore} from '../../../storage/index.mts';
import type {OwnedWritingScope} from '../../writing-resources.mts';
import {evaluate} from '../../source-tools.mts';
import {Error} from '../error.mts';
import {ResourceTools, ReadSerde, withoutVersions, encode, type Entry} from '../resource-tools.mts';
import type {InventoryAnswers} from '../inventory-questions.mts';
import {find, id as fileId} from './file-handle.mts';
import {name} from './discovery.mts';
import {address} from './source-link.mts';
export class ProofFailure extends globalThis.Error {constructor(readonly failure: Failure<Error>, readonly confirmed: boolean) {super(String(failure.error));}}
export async function runtimeStructuredRead(this: ResourceTools, call: ToolCall): Promise<ToolOutput | null> {if (call.name !== 'research_read_source' || (!isJsonObject(call.arguments) || call.arguments.view !== 'structured') || this.store.paperReadingSource() !== null) return null; const binding = this.store.nativeNoteTrace(); if (binding === null) return SourceReadError.missingBinding().intoOutput(this.record, call); try {return {content: encode(await binding.service.readStructuredSource(this.store, binding.packageKey, this.record, call)), is_error: false};} catch (cause) {if (!(cause instanceof SourceReadError)) throw cause; return cause.intoOutput(this.record, call);}}
export interface AuthorizedStructuredRead {paperId: string; attachmentId: string; pageIndex: number | null; scopes: [string, number | null][]; identity: ContextText; name: string; sourceUrl: string | null; fileId: string | null}
export async function capture(store: AppStore, record: SubmissionRecord, db: Connection, call: ToolCall, scope: OwnedWritingScope | null, inventories?: InventoryAnswers): Promise<AuthorizedStructuredRead> {let args; try {args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));} catch {throw new Error('InvalidInput');} if (call.name !== 'research_read_source' || args.view !== 'structured') throw new Error('InvalidInput'); const tools = new ResourceTools(store, record, scope), entries = await tools.selectedEntries(db, call, undefined, inventories), entry = find(entries, args.sourceId, args.fileId), selected = entry.resource; if (selected?.kind !== 'paper' || selected.attachmentId === null) throw new Error('InvalidInput'); const scopes = (await tools.entries(db, undefined, inventories)).flatMap(entry => entry.resource?.kind === 'paper' && entry.resource.resourceId === selected.resourceId && entry.resource.attachmentId !== null ? [[entry.resource.attachmentId, entry.resource.pageIndex] as [string, number | null]] : []); scopes.sort(([a, x], [b, y]) => Buffer.compare(Buffer.from(a), Buffer.from(b)) || (x === null ? y === null ? 0 : -1 : y === null ? 1 : x - y)); const unique = scopes.filter((item, index) => index === 0 || item[0] !== scopes[index - 1]![0] || item[1] !== scopes[index - 1]![1]); return {paperId: selected.resourceId, attachmentId: selected.attachmentId, pageIndex: selected.pageIndex, scopes: unique, identity: {...entry.identity}, name: name(entry), sourceUrl: address(entry), fileId: fileId(entry)};}
export async function publish(db: Connection, record: SubmissionRecord, call: ToolCall, authorized: AuthorizedStructuredRead, snapshot: string, value: JsonValue): Promise<JsonValue> {
  let args; try {args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));} catch {throw new ProofFailure(Failure.original(new Error('InvalidInput')), false);} const proof = {kind: 'structuredEvidenceRead', paperId: authorized.paperId, snapshotId: snapshot, scopes: authorized.scopes}, path = object('library', [authorized.paperId]);
  try {await db.run('insert into agent_text_read_scopes(conversation_id,scope_request_id,path,version,snapshot_json) values(?1,?2,?3,?4,?5) on conflict(conversation_id,scope_request_id,path) do update set version=excluded.version,snapshot_json=excluded.snapshot_json', [record.conversation_id, record.request_id, path, snapshot, encode(proof)]);} catch (cause) {throw new ProofFailure(new Failure(new Error('Unavailable'), FailureCause.SourceDatabase(SafeDatabaseError.sql('source-proof', cause))), false);}
  const source = {...authorized.identity, text: encode(value), revision: snapshot}; let result; try {result = withoutVersions(evaluate({...record, input: {...record.input, context: [source]}}, {...call, arguments: {sourceId: authorized.identity.sourceId, startChar: args.startChar, maxChars: args.maxChars}}));} catch {throw new ProofFailure(Failure.original(new Error('InvalidInput')), true);} result.name = authorized.name; if (authorized.sourceUrl !== null) result.sourceUrl = authorized.sourceUrl; if (authorized.fileId !== null) result.fileId = authorized.fileId; return result;
}
