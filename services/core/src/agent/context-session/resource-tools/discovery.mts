// Original resource_tools/discovery.rs; Apache-2.0 Codex e363b08c bounded discovery/output contract.
// Copyright 2025 OpenAI. Application IDs replace filesystem roots; no shell traversal.
import { RRegex } from 'rregex';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isJsonObject, rustTrim } from '@research-assistant/agent-core/primitives';
import { RunError } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { Error } from '../error.mts';
import { resource } from '../resource-grants.mts';
import { isFileResource, isValidResourceKind, ResourceSerde } from '../sources.mts';
import type { ResourceTools, Entry } from '../resource-tools.mts';
import { address } from './source-link.mts';
import { id as fileId } from './file-handle.mts';

const PAGE_BYTES = 32 * 1024;

export interface Filters {
  resourceId: string | null;
  nameQuery: string | null;
  pathGlob: string | null;
  resourceType: string | null;
}

interface Args extends Filters {
  offset: bigint;
  limit: bigint;
}
const stringOption = { shape: { kind: 'option', item: { kind: 'string' } } } as const;
const ArgsSerde = defineSerde<Args>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    resourceId: stringOption,
    nameQuery: stringOption,
    pathGlob: stringOption,
    resourceType: stringOption,
    offset: { shape: { kind: 'usize' }, default: 0n },
    limit: { shape: { kind: 'usize' }, default: 20n },
  },
});

export function filterProperties(): [string, JsonValue][] {
  return [
    [
      "resourceId",
      {
        type: 'string',
        minLength: 1,
        maxLength: 1024,
        description: 'Authorized source/project object ID; never a local filesystem path.',
      },
    ],
    [
      "nameQuery",
      {
        type: 'string',
        minLength: 1,
        maxLength: 512,
        description: 'Case-insensitive literal substring in current display name or project-relative path; does not read content.',
      },
    ],
    [
      "pathGlob",
      {
        type: 'string',
        minLength: 1,
        maxLength: 512,
        description: 'Case-insensitive name/path glob: * matches within a component, ** crosses /, ? matches one character. No regex, braces or character classes. A pattern without / matches the basename; e.g. *.pdf or sections/**/*.tex.',
      },
    ],
    [
      "resourceType",
      {
        type: 'string',
        minLength: 1,
        maxLength: 64,
        description: 'Authorized resource kind token (e.g. source, note, workspaceFile, portrait, structuredReading, readingTemplate, templateCatalog).',
      },
    ],
  ];
}

export function definition(find: boolean): ToolDefinition {
  return {
    namespace: null,
    name: find ? 'research_find_sources' : 'research_list_sources',
    description: find ? 'Find current readable resource NAMES/PATHS without loading bodies. REQUIRED: supply at least one of nameQuery, pathGlob or resourceType. resourceId alone is NOT a search filter and will be rejected. To discover reading templates, use resourceType: readingTemplate and optionally resourceId to scope the catalog. To browse a catalog without a search filter, use research_list_sources with resourceId instead. Never call find with empty arguments. AND filters, stable name order, up to 20 compact entries and 32 KiB per page; follow nextOffset only when needed. Unreadable entries are omitted. Use returned sourceId with read/search tools.' : 'List current readable resources, optionally narrowed by resourceId, nameQuery, pathGlob or resourceType. Up to 20 compact names/identities/permissions and 32 KiB per page; follow nextOffset. Prefer research_find_sources for targeted discovery, not paging the entire inventory. No bodies or local authorization anchors are returned.',
    parameters: {
      type: 'object',
      properties: {
        offset: { type: 'integer', minimum: 0 },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
        },
        ...Object.fromEntries(filterProperties()),
      },
      additionalProperties: false,
    },
  };
}

function parse(call: ToolCall): Args {
  let args;
  try {
    args = ArgsSerde.decode(encodeCanonicalJsonValue(call.arguments));
  } catch {
    throw new RunError('ToolArguments', 'Provide optional resourceId, nameQuery, pathGlob, resourceType, offset and limit (1–20). No extra fields.');
  }
  if (args.limit < 1n || args.limit > 20n) {
    throw new RunError('ToolArguments', 'limit must be 1–20; follow nextOffset for more results.');
  }
  validateFilters(args);
  if (call.name === 'research_find_sources' && args.nameQuery === null && args.pathGlob === null && args.resourceType === null) {
    throw new RunError('ToolArguments', 'Find requires nameQuery, pathGlob or resourceType. Use research_list_sources for an unfiltered page.');
  }
  return args;
}

export function validate(call: ToolCall): void {
  parse(call);
}

export function validateFilters(filters: Filters): void {
  for (const [name, value, max] of [
    ['resourceId', filters.resourceId, 1024],
    ['nameQuery', filters.nameQuery, 512],
    ['pathGlob', filters.pathGlob, 512],
  ] as const) {
    if (value !== null && (rustTrim(value) === '' || Buffer.byteLength(value) > max || value.includes('\0'))) {
      throw new RunError('ToolArguments', `${name} must be non-empty, without NUL, and at most ${max} UTF-8 bytes.`);
    }
  }
  if (filters.resourceType !== null && !isValidResourceKind(filters.resourceType)) {
    throw new RunError('ToolArguments', 'resourceType must be a valid resource kind token.');
  }
  if (filters.pathGlob !== null) {
    try {
      glob(filters.pathGlob).free();
    } catch {
      throw new RunError('ToolArguments', 'Invalid pathGlob; use *, ** and ? in names or relative paths, without .., absolute paths, braces or character classes.');
    }
  }
}

function glob(pattern: string): RRegex {
  if (pattern.startsWith('/') || pattern.includes('\\') || pattern.split('/').includes('..') || [...pattern].some(c => '[]{}'.includes(c))) {
    throw new Error('InvalidInput');
  }
  const chars = [...pattern];
  let expression = '^';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === undefined)
      throw new Error('InvalidInput');
    if (c === '*' && chars[i + 1] === '*') {
      i++;
      if (chars[i + 1] === '/') {
        i++;
        expression += '(?:.*/)?';
      } else {
        expression += '.*';
      }
    } else if (c === '*') {
      expression += '[^/]*';
    } else if (c === '?') {
      expression += '[^/]';
    } else {
      expression += '\\.^$|?*+()[]{}#&-~'.includes(c) ? '\\' + c : c;
    }
  }
  try {
    return new RRegex('(?is)' + expression + '$', { sizeLimit: 1024 * 1024 });
  } catch {
    throw new Error('InvalidInput');
  }
}

function identity(entry: Entry): Readonly<Record<string, JsonValue>> {
  const value = entry.resource === null ? { kind: 'historical' } : decodeJsonValue(ResourceSerde.encode(entry.resource));
  if (!isJsonObject(value))
    throw new Error('InvalidInput');
  return value;
}

function anchor(entry: Entry): Readonly<Record<string, JsonValue>> | null {
  try {
    const value = entry.identity.anchor === null ? null : decodeJsonValue(Buffer.from(entry.identity.anchor));
    return isJsonObject(value) ? value : null;
  } catch {
    return null;
  }
}

function resourceType(entry: Entry): JsonValue {
  const value = anchor(entry);
  return value !== null && Object.hasOwn(value, 'resourceKind') ? value.resourceKind ?? null : identity(entry).kind ?? null;
}

export function name(entry: Entry): string {
  const value = anchor(entry);
  if (typeof value?.label === 'string')
    return value.label;
  if (entry.resource !== null && isFileResource(entry.resource)) {
    return entry.resource.path;
  }
  try {
    const value = decodeJsonValue(Buffer.from(entry.identity.text));
    return isJsonObject(value) && typeof value.label === 'string' ? value.label : 'Historical source';
  } catch {
    return 'Historical source';
  }
}

export function filter(tools: ResourceTools, entries: Entry[], filters: Filters): void {
  if (filters.resourceId !== null) {
    const owner = filters.resourceId;
    const authorized = entries.some(entry => entry.owner === owner || entry.identity.resourceId === owner) || tools.record.input.context.some(source => resource(source)?.resourceId === owner);
    if (!authorized)
      throw new Error('SourceUnavailable');
    entries.splice(0, entries.length, ...entries.filter(entry => entry.owner === owner || entry.identity.resourceId === owner));
  }
  const query = filters.nameQuery?.toLowerCase() ?? null;
  const pattern = filters.pathGlob === null ? null : glob(filters.pathGlob);
  try {
    entries.splice(0, entries.length, ...entries.filter(entry => {
      if (filters.resourceType !== null && resourceType(entry) !== filters.resourceType) {
        return false;
      }
      const display = name(entry);
      if (query !== null && !display.toLowerCase().includes(query))
        return false;
      const candidate = filters.pathGlob !== null && !filters.pathGlob.includes('/') ? display.split('/').at(-1) ?? display : display;
      return pattern === null || pattern.isMatch(candidate);
    }));
  } finally {
    pattern?.free();
  }
}

function row(entry: Entry): JsonValue {
  const original = name(entry);
  const shortened = [...original].slice(0, 256).join('');
  const resource = identity(entry);
  const result: Record<string, JsonValue> = {
    sourceId: entry.identity.sourceId,
    kind: entry.identity.kind,
    resourceType: resourceType(entry),
    resourceId: entry.identity.resourceId,
    ownerResourceId: entry.owner,
    name: shortened,
    nameTruncated: original !== shortened,
    access: anchor(entry)?.contextAccess ?? 'readOnly',
  };
  const url = address(entry);
  if (url !== null)
    result.sourceUrl = url;
  for (const key of ['path', 'attachmentId', 'pageIndex']) {
    if (resource[key] != null)
      result[key] = resource[key];
  }
  const file = fileId(entry);
  if (file !== null)
    result.fileId = file;
  return result;
}
const bytes = (value: JsonValue): number => encodeCanonicalJsonValue(value).length;

export function evaluate(tools: ResourceTools, _db: unknown, entries: Entry[], call: ToolCall): JsonValue {
  const args = parse(call);
  filter(tools, entries, args);
  entries.sort((a, b) => Buffer.compare(Buffer.from(name(a).toLowerCase()), Buffer.from(name(b).toLowerCase())) || Buffer.compare(Buffer.from(a.identity.sourceId), Buffer.from(b.identity.sourceId)));
  if (args.offset > BigInt(entries.length))
    throw new Error('InvalidInput');
  const rows: JsonValue[] = [];
  const result: {
    turnId: string;
    total: bigint;
    nextOffset: bigint | null;
    sources: JsonValue[];
    outputByteLimit: bigint;
  } = {
    turnId: tools.record.turn_id,
    total: BigInt(entries.length),
    nextOffset: null,
    sources: rows,
    outputByteLimit: BigInt(PAGE_BYTES),
  };
  for (const entry of entries.slice(Number(args.offset), Number(args.offset + args.limit))) {
    rows.push(row(entry));
    const next = args.offset + BigInt(rows.length);
    result.nextOffset = next < BigInt(entries.length) ? next : null;
    if (bytes(result) > PAGE_BYTES) {
      rows.pop();
      if (rows.length === 0)
        throw new Error('Budget');
      result.nextOffset = args.offset + BigInt(rows.length);
      break;
    }
  }
  return result;
}

export function boundMatches(value: JsonValue, offset: bigint): JsonValue {
  if (!isJsonObject(value))
    throw new Error('InvalidInput');
  const owned: Record<string, JsonValue> = { ...value, outputByteLimit: BigInt(PAGE_BYTES) };
  let matches: JsonValue[] | null = null;
  if (Array.isArray(value.matches)) {
    matches = value.matches.map((matched: JsonValue) => {
      if (!isJsonObject(matched))
        throw new Error('InvalidInput');
      const row = { ...matched };
      delete row.anchor;
      return row;
    });
    owned.matches = matches;
  }
  while (bytes(owned) > PAGE_BYTES) {
    if (matches === null)
      throw new Error('InvalidInput');
    matches.pop();
    if (matches.length === 0)
      throw new Error('Budget');
    owned.nextOffset = offset + BigInt(matches.length);
  }
  return owned;
}
// Same Core bindings used by the original in-module regression tests.
export { glob, PAGE_BYTES };
