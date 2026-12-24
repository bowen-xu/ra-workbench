import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original context_session/resource_tools.rs: current resources over the unique runner/source contracts.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { RunError, ToolExecutor, type ToolOutput } from '@research-assistant/agent-core/runner';
import { checkModelSignal, type ToolCall, type ToolDefinition } from '@research-assistant/agent-core/model';
import type { SubmissionRecord, ContextText } from '@research-assistant/agent-core/submission';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import { ComposedToolExecutor } from '../composed-tools.mts';
import * as sourceTools from '../source-tools.mts';
import * as textTools from '../text-tools/index.mts';
import { decodeObject } from '../tool-arguments.mts';
import { nativeScopeForContext, WorkspaceScope, type OwnedWorkspaceScope } from '../workspace-resources.mts';
import { Error, sourceParseFailedDetail } from './error.mts';
import * as docling from './docling-source.mts';
import { isAttachmentResource, materialize, type Resource } from './sources.mts';
import { resource } from './resource-grants.mts';
import { observePreparationLabels, type LabelAnswers } from './label-questions.mts';
import { observeInventory, type InventoryAnswers } from './inventory-questions.mts';
import { observeOwnership, type OwnershipAnswers } from './ownership-questions.mts';
import { hasDescriptorProvider, observeDescriptors, type DescriptorAnswers } from './descriptor-questions.mts';
import * as directory from './resource-tools/directory.mts';
import * as discovery from './resource-tools/discovery.mts';
import * as file from './resource-tools/file-handle.mts';
import * as links from './resource-tools/source-link.mts';
import * as preparation from './resource-tools/preparation.mts';
import * as structuredRuntime from './resource-tools/structured-runtime.mts';
import * as providedSources from './resource-tools/provided-sources.mts';

export * as structuredRuntime from './resource-tools/structured-runtime.mts';
export * as sourceLink from './resource-tools/source-link.mts';

export interface Entry {
  identity: ContextText;
  resource: Resource | null;
  owner: string | null;
}

export interface Read {
  sourceId: string | null;
  fileId: string | null;
  startChar: bigint;
  maxChars: bigint;
  view: string | null;
  startPage: bigint | null;
  endPage: bigint | null;
}

export interface Search extends discovery.Filters {
  query: string;
  sourceId: string | null;
  fileId: string | null;
  offset: bigint;
  startPage: bigint | null;
  endPage: bigint | null;
}
const stringOption = { shape: { kind: 'option', item: { kind: 'string' } } } as const;
const usizeOption = { shape: { kind: 'option', item: { kind: 'usize' } } } as const;
export const ReadSerde = defineSerde<Read>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    sourceId: stringOption,
    fileId: stringOption,
    startChar: { shape: { kind: 'usize' }, default: 0n },
    maxChars: { shape: { kind: 'usize' }, default: 8000n },
    view: stringOption,
    startPage: usizeOption,
    endPage: usizeOption,
  },
});
export const SearchSerde = defineSerde<Search>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    query: { shape: { kind: 'string' } },
    sourceId: stringOption,
    fileId: stringOption,
    offset: { shape: { kind: 'usize' }, default: 0n },
    resourceId: stringOption,
    nameQuery: stringOption,
    pathGlob: stringOption,
    resourceType: stringOption,
    startPage: usizeOption,
    endPage: usizeOption,
  },
});

function resolvePageRange(startPage: bigint | null, endPage: bigint | null): { readonly startPage: number; readonly endPage: number } | null {
  if (startPage === null && endPage === null) return null;
  const start1 = startPage ?? 1n;
  const end1 = endPage ?? startPage!;
  if (start1 < 1n || end1 < start1 || end1 > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('InvalidInput');
  }
  return { startPage: Number(start1 - 1n), endPage: Number(end1 - 1n) };
}

function validatePageRangeArgs(startPage: bigint | null, endPage: bigint | null): void {
  if (startPage === null && endPage === null) return;
  if (startPage !== null && startPage < 1n) {
    throw new RunError('ToolArguments', 'startPage must be a 1-based positive integer (>= 1).');
  }
  if (endPage !== null && endPage < 1n) {
    throw new RunError('ToolArguments', 'endPage must be a 1-based positive integer (>= 1).');
  }
  if (startPage !== null && endPage !== null && endPage < startPage) {
    throw new RunError('ToolArguments', 'endPage must be greater than or equal to startPage.');
  }
}
export const encode = (value: JsonValue): string => Buffer.from(encodeCanonicalJsonValue(value)).toString();

export function noteReadError(reason: string, page: string, request: string): Error {
  return reason.startsWith('MODEL_NOTE_TEXT_VIEW_UNSTABLE:') ? new Error('NoteTextViewUnstable', { page_id: page, request_id: request }) : new Error('SourceUnavailable');
}

export function registration(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration): Promise<OwnedToolRegistration> {
  return registrationInner(store, record, existing, null);
}

export function registrationWithWorkspace(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration, workspace: textTools.FileWorkspaceHandle): Promise<OwnedToolRegistration> {
  return registrationInner(store, record, existing, workspace);
}

function registrationInner(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration, workspace: textTools.FileWorkspaceHandle): Promise<OwnedToolRegistration> {
  if (!record.input.context.some(source => resource(source) !== null)) {
    return textRegistration(store, record, existing, workspace);
  }
  const tools = new ResourceTools(store, record, null);
  const [previous, executor] = existing.intoParts();
  const own = tools.definitions();
  const retained = previous.filter(definition => !own.some(tool => tool.name === definition.name && tool.namespace === definition.namespace));
  return textRegistration(store, record, OwnedToolRegistration.new([...retained, ...own], new ComposedToolExecutor(tools, own, executor, retained)), workspace);
}

function textRegistration(store: AppStore, record: SubmissionRecord, existing: OwnedToolRegistration, workspace: textTools.FileWorkspaceHandle): Promise<OwnedToolRegistration> {
  return workspace !== null ? textTools.registrationWithWorkspace(store, record, existing, workspace) : textTools.registration(store, record, existing);
}

export async function noteAccess(store: AppStore, record: SubmissionRecord, db: Connection, page: string, write: boolean, scope: OwnedWorkspaceScope | null, inventories?: InventoryAnswers, labels?: LabelAnswers, ownership?: OwnershipAnswers): Promise<boolean> {
  const tools = new ResourceTools(store, record, scope);
  const entries = await tools.entries(db, labels, inventories, ownership);
  return entries.some(entry => {
    if (entry.resource?.kind !== 'note' || entry.resource.resourceId !== page) {
      return false;
    }
    if (!write)
      return true;
    try {
      if (entry.identity.anchor === null)
        return false;
      const anchor = decodeJsonValue(Buffer.from(entry.identity.anchor));
      return isJsonObject(anchor) && anchor.contextAccess === 'readWrite';
    } catch {
      return false;
    }
  });
}

export class ResourceTools extends ToolExecutor {
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, public scope: OwnedWorkspaceScope | null = null) {
    super();
  }
  clone(): ResourceTools {
    return new ResourceTools(this.store, this.record, this.scope);
  }
  workspaceScope() {
    const source = this.store.workspaceResourceSource();
    return this.scope !== null ? WorkspaceScope.Native(this.scope) : source === null ? null : WorkspaceScope.Static(source);
  }
  definitions(): ToolDefinition[] {
    const definitions = structuredClone(sourceTools.definitions(this.record));
    for (const [index, tool] of definitions.entries()) {
      if (tool.name === 'research_list_sources') {
        definitions[index] = discovery.definition(false);
      } else if (tool.name === 'research_read_source') {
        let parameters = tool.parameters;
        if (isJsonObject(parameters)) {
          const owned = { ...parameters };
          const properties = parameters.properties;
          if (properties !== undefined && isJsonObject(properties)) {
            owned.properties = {
              ...properties,
              fileId: file.schema(),
              view: {
                type: 'string',
                enum: ['raw', 'structured', 'outline', 'text'],
                description: 'PDF views: text returns clean coordinate-free, page-tagged prose and table text (recommended for fast reading); outline returns total page count and chapter/section headers with 1-based page numbers; structured reads normalized evidence with stable evidenceItemId and quoteExact values; default raw returns Docling JSON (with inline base64 images stripped, or compacted to text when >8 MiB). For large PDFs, combine with startPage/endPage (1-based inclusive).',
              },
              startPage: {
                type: 'integer',
                minimum: 1n,
                description: 'Optional 1-based inclusive start page for PDF reads (recommended 10–25 pages per call on large textbooks).',
              },
              endPage: {
                type: 'integer',
                minimum: 1n,
                description: 'Optional 1-based inclusive end page for PDF reads (defaults to startPage if only startPage is given).',
              },
            };
          }
          delete owned.required;
          parameters = owned;
        }
        definitions[index] = {
          ...tool,
          description: "Read current authorized content by fileId from the source prompt/directory, or by the listed sourceId for a precise scope. Exactly one handle is required. Offsets count Unicode characters; maxChars defaults to 8000, accepts 1–8000; follow nextChar. For large PDFs/textbooks, use view='outline' to inspect total pages and chapters, then pass startPage/endPage (1-based inclusive) with view='text' (fast clean prose) or view='structured' (exact evidence locators). PDF reads automatically prepare missing current-version Docling content and wait for it; saved parses are reused. Results remain in conversation history.",
          parameters,
        };
      } else if (tool.name === 'research_search_sources') {
        let parameters = tool.parameters;
        if (isJsonObject(parameters)) {
          const properties = parameters.properties;
          if (properties !== undefined && isJsonObject(properties)) {
            parameters = {
              ...parameters,
              properties: {
                ...properties,
                fileId: file.schema(),
                ...Object.fromEntries(discovery.filterProperties()),
                startPage: {
                  type: 'integer',
                  minimum: 1n,
                  description: 'Optional 1-based inclusive start page when narrowing search within a PDF.',
                },
                endPage: {
                  type: 'integer',
                  minimum: 1n,
                  description: 'Optional 1-based inclusive end page when narrowing search within a PDF.',
                },
              },
            };
          }
        }
        definitions[index] = {
          ...tool,
          description: "Search current authorized CONTENT for a case-sensitive literal query; 20 matching snippets per page. Narrow with fileId or sourceId, resourceId, nameQuery, pathGlob, resourceType, or PDF startPage/endPage (1-based inclusive). Matching PDFs automatically prepare missing current-version Docling content; saved parses are reused. For NAME/PATH discovery use research_find_sources. Scan budget is 8 MiB; narrow the search on a budget error.",
          parameters,
        };
      }
    }
    definitions.push(discovery.definition(true));
    return definitions;
  }
  async read(
    db: Connection,
    entry: Entry,
    inventories?: InventoryAnswers,
    descriptors?: DescriptorAnswers,
    labels?: LabelAnswers,
    ownership?: OwnershipAnswers,
    doclingOptions?: docling.DoclingSourceOptions,
  ): Promise<ContextText> {
    if (entry.resource?.kind === 'structuredObject') {
      throw new Error('SourceUnavailable');
    }
    if (doclingOptions !== undefined && (doclingOptions.view === 'outline' || doclingOptions.view === 'text' || doclingOptions.pageRange != null)) {
      if (entry.resource === null || !isAttachmentResource(entry.resource)) {
        throw new Error('InvalidInput');
      }
      const sources = await docling.sourceDocument(
        db,
        entry.resource.resourceId,
        entry.resource.attachmentId,
        entry.resource.pageIndex,
        descriptors,
        entry.resource.kind,
        doclingOptions,
      );
      if (sources.length !== 1)
        throw new Error('SourceUnavailable');
      return { ...sources[0]!, sourceId: entry.identity.sourceId };
    }
    if (await textTools.currentContract(db, this.record) && entry.resource?.kind === 'note') {
      let snapshot;
      try {
        snapshot = await textTools.readNoteView(this.store, this.record, db, entry.resource.resourceId, this.scope, inventories, labels, ownership);
      } catch (cause) {
        throw noteReadError(String(cause), entry.resource.resourceId, this.record.request_id);
      }
      return {
        ...entry.identity,
        text: snapshot.text,
        revision: snapshot.version,
      };
    }
    if (entry.resource !== null) {
      const sources = await materialize(db, this.store, [entry.resource], descriptors, ownership, inventories);
      if (sources.length !== 1)
        throw new Error('SourceUnavailable');
      return { ...sources[0]!, sourceId: entry.identity.sourceId };
    }
    return { ...entry.identity };
  }
  async labelsFor(call: ToolCall, signal?: AbortSignal): Promise<LabelAnswers | undefined> {
    if (![
      "research_list_sources",
      "research_find_sources",
      "research_read_source",
      "research_search_sources",
    ].includes(call.name)) {
      return undefined;
    }
    const resources = this.record.input.context.map(resource).filter((value): value is Resource => value !== null);
    if (resources.length === 0 || resources.length > 32) {
      return undefined;
    }
    const providers = this.store.contextSourceProviders();
    if (providers === null || resources.some(value => 'parts' in value && value.kind !== 'noteGroup' && value.newMemberAccess !== null && providers.provider(value.kind)?.inventory === undefined)) {
      return undefined;
    }
    try {
      return await observePreparationLabels(this.store, resources, signal);
    } catch (cause) {
      checkModelSignal(signal);
      throw cause;
    }
  }
  async inventoriesFor(signal?: AbortSignal): Promise<InventoryAnswers | undefined> {
    const resources = this.record.input.context.map(resource).filter((value): value is Resource => value !== null);
    if (resources.length > 32)
      return undefined;
    try {
      return await observeInventory(this.store, resources, signal);
    } catch (cause) {
      checkModelSignal(signal);
      throw cause;
    }
  }
  async ownershipFor(signal?: AbortSignal): Promise<OwnershipAnswers | undefined> {
    const resources = this.record.input.context.map(resource).filter((value): value is Resource => value !== null);
    if (resources.length > 32)
      return undefined;
    try {
      return await observeOwnership(this.store, resources, [], signal);
    } catch (cause) {
      checkModelSignal(signal);
      throw cause;
    }
  }
  async descriptorsFor(call: ToolCall, labels?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers, signal?: AbortSignal): Promise<DescriptorAnswers | undefined> {
    const rawContent = call.name === 'research_search_sources' || call.name === 'research_read_source' && !(isJsonObject(call.arguments) && call.arguments.view === 'structured');
    if (!rawContent || !hasDescriptorProvider(this.store))
      return undefined;
    let selected: Entry[];
    const guard = await this.store.connection();
    try {
      selected = await this.selectedEntries(guard.raw, call, labels, inventories, ownership);
    } catch {
      checkModelSignal(signal);
      return undefined;
    } finally {
      await guard.close();
    }
    const resources = selected.flatMap(entry => entry.resource !== null ? [entry.resource] : []);
    if (resources.length === 0)
      return undefined;
    try {
      return await observeDescriptors(this.store, resources, signal);
    } catch (cause) {
      checkModelSignal(signal);
      throw cause;
    }
  }
  async evaluate(call: ToolCall, signal?: AbortSignal): Promise<JsonValue> {
    checkModelSignal(signal);
    const labels = await this.labelsFor(call, signal);
    const rawContent = call.name === 'research_search_sources' || call.name === 'research_read_source' && !(isJsonObject(call.arguments) && call.arguments.view === 'structured');
    const inventories = [
      "research_list_sources",
      "research_find_sources",
      "research_read_source",
      "research_search_sources",
    ].includes(call.name) ? await this.inventoriesFor(signal) : undefined;
    const ownership = [
      "research_list_sources",
      "research_find_sources",
      "research_read_source",
      "research_search_sources",
    ].includes(call.name) ? await this.ownershipFor(signal) : undefined;
    const descriptors = await this.descriptorsFor(call, labels, inventories, ownership, signal);
    checkModelSignal(signal);
    const guard = await this.store.connection();
    try {
      checkModelSignal(signal);
      const result = await this.evaluateWith(guard.raw, call, async (db, entry, doclingOptions) => {
        checkModelSignal(signal);
        if (rawContent && entry.resource !== null && this.store.contextSourceProviders()?.provider(entry.resource.kind)?.operation !== undefined) {
          throw new Error('SourceUnavailable');
        }
        const value = await this.read(db, entry, inventories, descriptors, labels, ownership, doclingOptions);
        checkModelSignal(signal);
        return value;
      }, labels, inventories, ownership);
      checkModelSignal(signal);
      return result;
    } finally {
      await guard.close();
    }
  }
  async evaluateWith(
    db: Connection,
    call: ToolCall,
    read: (db: Connection, entry: Entry, doclingOptions?: docling.DoclingSourceOptions) => Promise<ContextText>,
    labels?: LabelAnswers,
    inventories?: InventoryAnswers,
    ownership?: OwnershipAnswers,
  ): Promise<JsonValue> {
    const entries = await this.selectedEntries(db, call, labels, inventories, ownership);
    if (call.name === 'research_list_sources' || call.name === 'research_find_sources') {
      return discovery.evaluate(this, db, entries, call);
    }
    if (call.name === 'research_read_source') {
      let args;
      try {
        args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));
      } catch {
        throw new Error('InvalidInput');
      }
      if (args.view === 'structured')
        throw new Error('SourceUnavailable');
      const pageRange = resolvePageRange(args.startPage, args.endPage);
      const doclingOptions: docling.DoclingSourceOptions | undefined =
        args.view === 'outline' || args.view === 'text' || pageRange !== null
          ? {
              view: args.view === 'outline' ? 'outline' : args.view === 'text' ? 'text' : 'raw',
              pageRange,
            }
          : undefined;
      const entry = file.find(entries, args.sourceId, args.fileId);
      const source = await read(db, entry, doclingOptions);
      const record = { ...this.record, input: { ...this.record.input, context: [source] } };
      const request = {
        ...call,
        arguments: {
          sourceId: entry.identity.sourceId,
          startChar: args.startChar,
          maxChars: args.maxChars,
        },
      };
      let result;
      try {
        result = withoutVersions(sourceTools.evaluate(record, request));
      } catch {
        throw new Error('InvalidInput');
      }
      result.name = discovery.name(entry);
      const address = links.address(entry), id = file.id(entry);
      if (address !== null)
        result.sourceUrl = address;
      if (id !== null)
        result.fileId = id;
      return result;
    }
    if (call.name === 'research_search_sources') {
      let args;
      try {
        args = SearchSerde.decode(encodeCanonicalJsonValue(call.arguments));
      } catch {
        throw new Error('InvalidInput');
      }
      if (args.query === '' || Buffer.byteLength(args.query) > 512) {
        throw new Error('InvalidInput');
      }
      const pageRange = resolvePageRange(args.startPage, args.endPage);
      const sourceId = args.sourceId !== null || args.fileId !== null ? entries[0]?.identity.sourceId : null;
      if (sourceId === undefined)
        throw new Error('SourceUnavailable');
      const context: ContextText[] = [];
      let bytes = 0;
      for (const entry of entries) {
        const doclingOptions = entry.resource !== null && isAttachmentResource(entry.resource)
          ? { view: 'text' as const, pageRange }
          : undefined;
        const source = await read(db, entry, doclingOptions);
        bytes += Buffer.byteLength(source.text);
        if (bytes > 8 * 1024 * 1024)
          throw new Error('Budget');
        context.push(source);
      }
      if (sourceId !== null && context.length === 0) {
        throw new Error('SourceUnavailable');
      }
      const entry = sourceId === null ? undefined : entries[0];
      const scope = entry === undefined ? null : { name: discovery.name(entry), sourceUrl: links.address(entry) };
      let result;
      try {
        result = withoutVersions(sourceTools.evaluate({ ...this.record, input: { ...this.record.input, context } }, { ...call, arguments: {
            query: args.query,
            sourceId,
            offset: args.offset,
          } }));
      } catch {
        throw new Error('InvalidInput');
      }
      if (scope !== null)
        result.scope = scope;
      if (Array.isArray(result.matches)) {
        result.matches = result.matches.map(match => {
          if (!isJsonObject(match))
            return match;
          const entry = entries.find(entry => match.sourceId === entry.identity.sourceId);
          if (entry === undefined)
            return match;
          const address = links.address(entry);
          return address === null ? match : { ...match, sourceUrl: address };
        });
      }
      return discovery.boundMatches(result, args.offset);
    }
    throw new Error('InvalidInput');
  }
  override requiresResultReceipt(call: ToolCall): boolean {
    return ![
      "research_list_sources",
      "research_find_sources",
      "research_read_source",
      "research_search_sources",
    ].includes(call.name);
  }
  override supportsParallel(call: ToolCall): boolean {
    if (call.name === 'research_list_sources' || call.name === 'research_find_sources') {
      return true;
    }
    return this.cancellationSafeToDrop(call);
  }
  override cancellationSafeToDrop(call: ToolCall): boolean {
    const args = isJsonObject(call.arguments) ? call.arguments : null;
    const rawRead = call.name === 'research_read_source' && (typeof args?.view !== 'string' || args.view === 'raw' || args.view === 'outline' || args.view === 'text');
    return (rawRead || call.name === 'research_search_sources') && this.record.input.context.length !== 0 && this.record.input.context.every(source => {
      const r = resource(source);
      return r !== null && (isAttachmentResource(r) || r.kind === 'structuredObject' || r.kind === 'structuredCatalog');
    });
  }
  override validate(call: ToolCall): void {
    if (call.name === 'research_list_sources' || call.name === 'research_find_sources') {
      return discovery.validate(call);
    }
    if (call.name === 'research_read_source') {
      const args = decodeObject(call.arguments, 'Provide fileId or sourceId, optional view (raw|structured|outline|text), startPage/endPage (1-based), startChar and maxChars (1–8000); no extra fields.', ReadSerde);
      if (args.view !== null && !['raw', 'structured', 'outline', 'text'].includes(args.view)) {
        throw new RunError('ToolArguments', 'view must be raw, structured, outline, or text');
      }
      validatePageRangeArgs(args.startPage, args.endPage);
      file.validate(args.sourceId, args.fileId, true);
      return sourceTools.validateArguments({
        ...call,
        arguments: {
          sourceId: args.sourceId ?? args.fileId,
          startChar: args.startChar,
          maxChars: args.maxChars,
        },
      });
    }
    if (call.name === 'research_search_sources') {
      const args = decodeObject(call.arguments, 'Provide query, optional fileId or sourceId, resourceId, nameQuery, pathGlob, resourceType, startPage/endPage (1-based) and offset; no extra fields.', SearchSerde);
      validatePageRangeArgs(args.startPage, args.endPage);
      file.validate(args.sourceId, args.fileId, false);
      discovery.validateFilters(args);
      return sourceTools.validateArguments({
        ...call,
        arguments: {
          query: args.query,
          sourceId: args.sourceId ?? args.fileId,
          offset: args.offset,
        },
      });
    }
    sourceTools.validateArguments(call);
  }
  override async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    checkModelSignal(signal);
    this.validate(call);
    const tools = this.clone();
    tools.scope = await nativeScopeForContext(tools.store, tools.record);
    checkModelSignal(signal);
    try {
      await tools.prepareContent(call, signal);
    } catch (cause) {
      if (cause instanceof Error)
        return contextOutput({ ok: false, error: cause });
      throw cause;
    }
    checkModelSignal(signal);
    const structured = await tools.runtimeStructuredRead(call, signal);
    checkModelSignal(signal);
    if (structured !== null)
      return structured;
    const provided = await tools.runtimeSourceRead(call, signal);
    checkModelSignal(signal);
    if (provided !== null)
      return provided;
    try {
      return contextOutput({ ok: true, value: await tools.evaluate(call, signal) });
    } catch (cause) {
      checkModelSignal(signal);
      if (cause instanceof Error)
        return contextOutput({ ok: false, error: cause });
      throw new RunError('ToolUnavailable');
    }
  }
  entries = directory.entries;
  append = directory.append;
  selectedEntries = preparation.selectedEntries;
  prepareContent = preparation.prepareContent;
  runtimeStructuredRead = structuredRuntime.runtimeStructuredRead;
  runtimeSourceRead = providedSources.runtimeSourceRead;
}

export function withoutVersions(value: Record<string, JsonValue>): Record<string, JsonValue>;

export function withoutVersions(value: JsonValue): JsonValue;

export function withoutVersions(value: JsonValue): JsonValue {
  if (!isJsonObject(value))
    return value;
  const owned = { ...value };
  delete owned.revision;
  delete owned.contextSnapshotId;
  if (Array.isArray(owned.matches)) {
    owned.matches = owned.matches.map(match => {
      if (!isJsonObject(match))
        return match;
      const ownedMatch = { ...match };
      delete ownedMatch.revision;
      return ownedMatch;
    });
  }
  return owned;
}
export type ContextResult = {
  ok: true;
  value: JsonValue;
} | {
  ok: false;
  error: Error;
};

function sourceParseGuidance(code?: string): string {
  switch (code) {
    case 'manual_start_required':
    case 'disconnected':
      return 'The local Docling service is currently disconnected (for example after idle shutdown). Ask the user to connect or start Docling in Settings → Local Services (设置 → 本地服务) and retry; never use the original PDF as a fallback.';
    case 'disabled':
      return 'The local Docling service is disabled. Ask the user to enable Docling in Settings → Local Services (设置 → 本地服务) and retry; never use the original PDF as a fallback.';
    case 'models_unavailable':
      return 'Required local Docling models are missing or unavailable. Ask the user to check or download Docling models in Settings → Local Services (设置 → 本地服务) and retry; never use the original PDF as a fallback.';
    case 'response_timeout':
      return 'Docling page parsing timed out; completed pages are cached locally so retrying can resume from the last finished page. Never use the original PDF as a fallback.';
    case 'start_failed':
    case 'unresponsive':
    case 'incompatible':
    case 'invalid_registry':
    case 'invalid_settings':
      return 'The local Docling service could not be started or reached. Report the exact error code and reason so the user can check Settings → Local Services (设置 → 本地服务); never use the original PDF as a fallback.';
    case 'attachment_error':
      return 'The PDF attachment could not be read for Docling parsing. Report the exact error code and reason; never use the original PDF as a fallback.';
    default:
      return 'Automatic Docling preparation failed. Report the exact error code and reason, check the local Docling service, and retry; never use the original PDF as a fallback.';
  }
}

export function contextOutput(result: ContextResult): ToolOutput {
  if (result.ok)
    return { content: encode(result.value), is_error: false };
  const error = result.error;
  const parseDetail = error.kind === 'SourceParseFailed' ? sourceParseFailedDetail(error.detail) : null;
  return {
    content: encode({
      error: error.message,
      ...(parseDetail
        ? {
            code: parseDetail.code,
            cause: parseDetail.reason,
            ...(parseDetail.requestId ? { requestId: parseDetail.requestId } : {}),
            ...(parseDetail.parseRunId ? { parseRunId: parseDetail.parseRunId } : {}),
            ...(parseDetail.attachmentId ? { attachmentId: parseDetail.attachmentId } : {}),
          }
        : {}),
      guidance: error.kind === 'SourceParseFailed'
        ? sourceParseGuidance(parseDetail?.code)
        : error.kind === 'NoteTextViewUnstable'
          ? 'The note text codec could not preserve its content. Preserve editor input and report this diagnostic; refreshing or reducing maxChars will not repair it.'
          : error.kind === 'Budget'
            ? 'Selected context exceeded the 8 MiB budget. For large PDFs, call research_read_source with view="outline" to inspect page count and chapters, then read or search with startPage and endPage (1-based inclusive, e.g. 10–25 pages per call). Never use the original PDF as a fallback.'
            : 'Re-list resources or re-read current authorized content; never use the original PDF as a fallback.',
    }),
    is_error: true,
  };
}
