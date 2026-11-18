// Original context_session/resource_tools.rs: current resources over the unique runner/source contracts.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RunError, ToolExecutor, type ToolOutput} from '@research-assistant/agent-core/runner';
import type {ToolCall, ToolDefinition} from '@research-assistant/agent-core/model';
import type {SubmissionRecord, ContextText} from '@research-assistant/agent-core/submission';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/index.mts';
import {ComposedToolExecutor} from '../composed-tools.mts';
import * as sourceTools from '../source-tools.mts';
import * as textTools from '../text-tools.mts';
import {decodeObject} from '../tool-arguments.mts';
import {nativeScopeForContext, nativeScope, staticScope, type OwnedWritingScope} from '../writing-resources.mts';
import {Error} from './index.mts';
import {materialize, type Resource} from './sources.mts';
import {resource} from './resource-grants.mts';
import * as directory from './resource-tools/directory.mts';
import * as discovery from './resource-tools/discovery.mts';
import * as file from './resource-tools/file-handle.mts';
import * as links from './resource-tools/source-link.mts';
import * as preparation from './resource-tools/preparation.mts';
import * as evidence from './resource-tools/evidence.mts';
import * as metadataRuntime from './resource-tools/metadata-runtime.mts';
import * as structuredRuntime from './resource-tools/structured-runtime.mts';
import * as writingRuntime from './resource-tools/writing-runtime.mts';
export {type FrozenReadingEvidence, frozenSourceSnapshotWith, frozenViewWith} from './resource-tools/evidence.mts';
export * as metadataRuntime from './resource-tools/metadata-runtime.mts'; export * as structuredRuntime from './resource-tools/structured-runtime.mts'; export * as sourceLink from './resource-tools/source-link.mts';
export interface Entry {identity: ContextText; resource: Resource | null; owner: string | null}
export interface Read {sourceId: string | null; fileId: string | null; startChar: bigint; maxChars: bigint; view: string | null}
export interface Search extends discovery.Filters {query: string; sourceId: string | null; fileId: string | null; offset: bigint}
const stringOption = {shape: {kind: 'option', item: {kind: 'string'}}} as const;
export const ReadSerde = defineSerde<Read>({kind: 'struct', denyUnknown: true, fields: {sourceId: stringOption, fileId: stringOption, startChar: {shape: {kind: 'usize'}, default: 0n}, maxChars: {shape: {kind: 'usize'}, default: 8000n}, view: stringOption}});
export const SearchSerde = defineSerde<Search>({kind: 'struct', denyUnknown: true, fields: {query: {shape: {kind: 'string'}}, sourceId: stringOption, fileId: stringOption, offset: {shape: {kind: 'usize'}, default: 0n}, resourceId: stringOption, nameQuery: stringOption, pathGlob: stringOption, resourceType: stringOption}});
export const encode = (value: unknown): string => Buffer.from(encodeCanonicalJsonValue(value)).toString();
export function noteReadError(reason: string, page: string, request: string): Error {return reason.startsWith('MODEL_NOTE_TEXT_VIEW_UNSTABLE:') ? new Error('NoteTextViewUnstable', {page_id: page, request_id: request}) : new Error('SourceUnavailable');}
export function registration(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration): OwnedToolRegistration {return registrationInner(store, record, existing, null);}
export function registrationWithWorkspace(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration, workspace: textTools.FileWorkspaceHandle): OwnedToolRegistration {return registrationInner(store, record, existing, workspace);}
function registrationInner(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration, workspace: textTools.FileWorkspaceHandle): OwnedToolRegistration {if (!record.input.context.some(source => resource(source) !== null)) return textRegistration(store, record, existing, workspace); const tools = new ResourceTools(store, record, null), [previous, executor] = existing.intoParts(), own = tools.definitions(), retained = previous.filter(definition => !own.some(tool => tool.name === definition.name && tool.namespace === definition.namespace)); return textRegistration(store, record, OwnedToolRegistration.new([...retained, ...own], new ComposedToolExecutor(tools, own, executor, retained)), workspace);}
function textRegistration(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration, workspace: textTools.FileWorkspaceHandle): OwnedToolRegistration {return process.platform === 'darwin' && workspace !== null ? textTools.registrationWithWorkspace(store, record, existing, workspace) : textTools.registration(store, record, existing);}
export async function noteAccess(store: AppStore, record: SubmissionRecord, db: Connection, page: string, write: boolean, scope: OwnedWritingScope | null): Promise<boolean> {const tools = new ResourceTools(store, record, scope), entries = await tools.entries(db); return entries.some(entry => {if (entry.resource?.kind !== 'note' || entry.resource.resourceId !== page) return false; if (!write) return true; try {return entry.identity.anchor !== null && decodeJsonValue(Buffer.from(entry.identity.anchor)).contextAccess === 'readWrite';} catch {return false;}});}
export class ResourceTools extends ToolExecutor {
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, public scope: OwnedWritingScope | null = null) {super();}
  clone(): ResourceTools {return new ResourceTools(this.store, this.record, this.scope);}
  writingScope() {return this.scope !== null ? nativeScope(this.scope) : this.store.writingResourceSource() === null ? null : staticScope(this.store.writingResourceSource());}
  definitions(): ToolDefinition[] {
    const definitions = structuredClone(sourceTools.definitions(this.record));
    for (const [index, tool] of definitions.entries()) {
      if (tool.name === 'research_list_sources') definitions[index] = discovery.definition(false);
      else if (tool.name === 'research_read_source') {tool.description = "Read current authorized content by fileId from the source prompt/directory, or by the listed sourceId for a precise scope. Exactly one handle is required. Offsets count Unicode characters; maxChars defaults to 8000, accepts 1–8000; follow nextChar. Re-read when content may have changed. PDF reads automatically prepare missing current-version Docling content and wait for it; saved parses are reused. Results remain in conversation history."; tool.parameters.properties.fileId = file.schema(); tool.parameters.properties.view = {type: 'string', enum: ['raw', 'structured'], description: 'PDF default raw returns current Docling. structured reads normalized evidence with stable evidenceItemId values for writing portraits/structured reading; no authority is added.'}; delete tool.parameters.required;}
      else if (tool.name === 'research_search_sources') {tool.description = 'Search current authorized CONTENT for a case-sensitive literal query; 20 matching snippets per page. Narrow with fileId or sourceId, resourceId, nameQuery, pathGlob or resourceType. Matching PDFs automatically prepare missing current-version Docling content; saved parses are reused. For NAME/PATH discovery use research_find_sources. Scan budget is 8 MiB; narrow the search on a budget error.'; tool.parameters.properties.fileId = file.schema(); for (const [key, schema] of discovery.filterProperties()) tool.parameters.properties[key] = schema;}
    } definitions.push(discovery.definition(true)); return definitions;
  }
  async read(db: Connection, entry: Entry): Promise<ContextText> {
    if (entry.resource?.kind === 'structuredObject') {let snapshot; try {snapshot = await textTools.readStructuredView(this.store, this.record, db, entry.resource.resourceId);} catch {throw new Error('SourceUnavailable');} return {...entry.identity, text: snapshot.text, revision: snapshot.version};}
    if (await textTools.currentContract(db, this.record) && entry.resource?.kind === 'note') {let snapshot; try {snapshot = await textTools.readNoteView(this.store, this.record, db, entry.resource.resourceId, this.scope);} catch (cause) {throw noteReadError(String(cause), entry.resource.resourceId, this.record.request_id);} return {...entry.identity, text: snapshot.text, revision: snapshot.version};}
    if (entry.resource !== null) {const sources = await materialize(db, this.store, [entry.resource]); if (sources.length !== 1) throw new Error('SourceUnavailable'); return {...sources[0]!, source_id: entry.identity.source_id};} return {...entry.identity};
  }
  async evaluate(call: ToolCall): Promise<JsonValue> {const guard = await this.store.connection(); try {return await this.evaluateWith(guard.raw, call, (db, entry) => this.read(db, entry));} finally {await guard.close();}}
  async evaluateWith(db: Connection, call: ToolCall, read: (db: Connection, entry: Entry) => Promise<ContextText>): Promise<JsonValue> {
    const entries = await this.selectedEntries(db, call);
    if (call.name === 'research_list_sources' || call.name === 'research_find_sources') return discovery.evaluate(this, db, entries, call);
    if (call.name === 'research_read_source') {let args; try {args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));} catch {throw new Error('InvalidInput');} const entry = file.find(entries, args.sourceId, args.fileId), source = args.view === 'structured' ? await this.structuredPdfSource(db, entry) : await read(db, entry), record = {...this.record, input: {...this.record.input, context: [source]}}, request = {...call, arguments: {sourceId: entry.identity.source_id, startChar: args.startChar, maxChars: args.maxChars}}; let result; try {result = withoutVersions(sourceTools.evaluate(record, request));} catch {throw new Error('InvalidInput');} result.name = discovery.name(entry); const address = links.address(entry), id = file.id(entry); if (address !== null) result.sourceUrl = address; if (id !== null) result.fileId = id; return result;}
    if (call.name === 'research_search_sources') {let args; try {args = SearchSerde.decode(encodeCanonicalJsonValue(call.arguments));} catch {throw new Error('InvalidInput');} if (args.query === '' || Buffer.byteLength(args.query) > 512) throw new Error('InvalidInput'); const sourceId = args.sourceId !== null || args.fileId !== null ? entries[0]?.identity.source_id : null; if (sourceId === undefined) throw new Error('SourceUnavailable'); const context: ContextText[] = []; let bytes = 0; for (const entry of entries) {const source = await read(db, entry); bytes += Buffer.byteLength(source.text); if (bytes > 8 * 1024 * 1024) throw new Error('Budget'); context.push(source);} if (sourceId !== null && context.length === 0) throw new Error('SourceUnavailable'); const entry = sourceId === null ? undefined : entries[0], scope = entry === undefined ? null : {name: discovery.name(entry), sourceUrl: links.address(entry)}; let result; try {result = withoutVersions(sourceTools.evaluate({...this.record, input: {...this.record.input, context}}, {...call, arguments: {query: args.query, sourceId, offset: args.offset}}));} catch {throw new Error('InvalidInput');} if (scope !== null) result.scope = scope; if (Array.isArray(result.matches)) for (const match of result.matches) {const entry = entries.find(entry => match.sourceId === entry.identity.source_id); if (entry !== undefined) {const address = links.address(entry); if (address !== null) match.sourceUrl = address;}} return discovery.boundMatches(result, args.offset);}
    throw new Error('InvalidInput');
  }
  override requiresResultReceipt(call: ToolCall): boolean {return !['research_list_sources', 'research_find_sources', 'research_read_source', 'research_search_sources'].includes(call.name);}
  override cancellationSafeToDrop(call: ToolCall): boolean {const rawRead = call.name === 'research_read_source' && (typeof call.arguments?.view !== 'string' || call.arguments.view === 'raw'); return (rawRead || call.name === 'research_search_sources') && this.record.input.context.length !== 0 && this.record.input.context.every(source => resource(source)?.kind === 'paper');}
  override validate(call: ToolCall): void {
    if (call.name === 'research_list_sources' || call.name === 'research_find_sources') return discovery.validate(call);
    if (call.name === 'research_read_source') {const args = decodeObject(call.arguments, ReadSerde, 'Provide fileId or sourceId, optional startChar and maxChars (1–8000); no extra fields.'); if (args.view !== null && !['raw', 'structured'].includes(args.view)) throw new RunError('ToolArguments', 'view must be raw or structured'); file.validate(args.sourceId, args.fileId, true); return sourceTools.validateArguments({...call, arguments: {sourceId: args.sourceId ?? args.fileId, startChar: args.startChar, maxChars: args.maxChars}});}
    if (call.name === 'research_search_sources') {const args = decodeObject(call.arguments, SearchSerde, 'Provide query, optional fileId or sourceId, resourceId, nameQuery, pathGlob, resourceType and offset; no extra fields.'); file.validate(args.sourceId, args.fileId, false); discovery.validateFilters(args); return sourceTools.validateArguments({...call, arguments: {query: args.query, sourceId: args.sourceId ?? args.fileId, offset: args.offset}});} sourceTools.validateArguments(call);
  }
  override async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    this.validate(call); const tools = this.clone(); tools.scope = await nativeScopeForContext(tools.store, tools.record);
    try {await tools.prepareContent(call);} catch (cause) {if (cause instanceof Error) return contextOutput({ok: false, error: cause}); throw cause;}
    const structured = await tools.runtimeStructuredRead(call); if (structured !== null) return structured; const metadata = await tools.runtimeMetadataRead(call); if (metadata !== null) return metadata; const writing = await tools.runtimeWritingRead(call); if (writing !== null) return writing;
    try {return contextOutput({ok: true, value: await tools.evaluate(call)});} catch (cause) {if (cause instanceof Error) return contextOutput({ok: false, error: cause}); throw new RunError('ToolUnavailable');}
  }
  entries = directory.entries; append = directory.append; selectedEntries = preparation.selectedEntries; prepareContent = preparation.prepareContent; structuredPdfSource = evidence.structuredPdfSource; runtimeMetadataRead = metadataRuntime.runtimeMetadataRead; runtimeStructuredRead = structuredRuntime.runtimeStructuredRead; runtimeWritingRead = writingRuntime.runtimeWritingRead;
}
export function withoutVersions(value: JsonValue): JsonValue {if (value !== null && typeof value === 'object' && !Array.isArray(value)) {delete value.revision; delete value.contextSnapshotId;} if (Array.isArray(value?.matches)) for (const match of value.matches) if (match !== null && typeof match === 'object' && !Array.isArray(match)) delete match.revision; return value;}
export type ContextResult = {ok: true; value: JsonValue} | {ok: false; error: Error};
export function contextOutput(result: ContextResult): ToolOutput {if (result.ok) return {content: encode(result.value), is_error: false}; const error = result.error; return {content: encode({error: error.message, guidance: error.kind === 'PaperParseFailed' ? 'Automatic Docling preparation failed. Check the local Docling service and retry; never use the original PDF as a fallback.' : error.kind === 'NoteTextViewUnstable' ? 'The note text codec could not preserve its content. Preserve editor input and report this diagnostic; refreshing or reducing maxChars will not repair it.' : 'Re-list resources or re-read current authorized content; never use the original PDF as a fallback.'}), is_error: true};}
