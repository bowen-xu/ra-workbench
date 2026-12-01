import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export type KnowledgeMapLayout = 'tree' | 'graph';
export interface KnowledgeMapNode {
  readonly id: string; readonly parentId: string | null; readonly label: string; readonly x: number; readonly y: number;
  readonly expanded?: boolean; readonly position?: {readonly x: number; readonly y: number}; readonly pinned?: boolean;
  readonly style?: JsonValue; readonly branch?: JsonValue;
}
export interface KnowledgeMapAssociation {readonly id: string; readonly from: string; readonly to: string}
export interface KnowledgeMapReference {
  readonly id: string; readonly kind: 'note' | 'map' | 'external'; readonly targetId: string; readonly label: string; readonly createdAt: string;
}
export interface KnowledgeMapTheme {readonly id: string; readonly name: string; readonly style: JsonValue}
export interface KnowledgeMapThumbnail {readonly layout: KnowledgeMapLayout; readonly x: number; readonly y: number; readonly width: number}
export interface KnowledgeMapRecord {
  readonly id: string; readonly title: string; readonly description: string; readonly accent: string;
  readonly createdAt: string; readonly updatedAt: string;
  readonly nodes: readonly KnowledgeMapNode[]; readonly references: readonly KnowledgeMapReference[];
  readonly associations?: readonly KnowledgeMapAssociation[]; readonly layout?: KnowledgeMapLayout; readonly settings?: JsonValue;
  readonly thumbnail?: KnowledgeMapThumbnail; readonly favorite?: boolean; readonly theme?: KnowledgeMapTheme;
}
export type KnowledgeMapChange =
  | {readonly kind: 'save'; readonly map: KnowledgeMapRecord; readonly expectedRevision: number}
  | {readonly kind: 'delete'; readonly id: string; readonly expectedRevision: number};
export interface KnowledgeMapCommit {
  readonly requestId: string;
  readonly changes: readonly KnowledgeMapChange[];
  readonly themes?: {readonly themes: readonly KnowledgeMapTheme[]; readonly expectedRevision: number};
  /** Adopts content of the former browser storage, at most once. */
  readonly legacyImport: boolean;
}

export type KnowledgeMapErrorCode = 'knowledge_map_invalid' | 'knowledge_map_revision_conflict' | 'knowledge_map_request_reused'
  | 'knowledge_map_already_imported' | 'knowledge_map_storage_error';
/** `outcome` states what the failed operation left in storage. */
export class KnowledgeMapError extends Error {
  constructor(readonly code: KnowledgeMapErrorCode, message: string, readonly outcome: 'notStarted' | 'rolledBack' | 'unknown',
    readonly details: Readonly<Record<string, JsonValue>> = {}, options?: ErrorOptions) {super(message, options); this.name = 'KnowledgeMapError';}
  toJSON(): JsonValue {return {code: this.code, message: this.message, outcome: this.outcome, ...this.details};}
}

const MAX_CHANGES = 256, MAX_NODES = 20_000, MAX_LINKS = 20_000, MAX_THEMES = 512, MAX_TEXT = 100_000;
function invalid(field: string): never {throw new KnowledgeMapError('knowledge_map_invalid', `知识地图数据无效：${field}`, 'notStarted', {field});}
/** Every accepted field has a column. An unknown one would be lost on save. */
function object(value: JsonValue | undefined, field: string, keys: readonly string[]): {readonly [key: string]: JsonValue} {
  if (value === undefined || !isJsonObject(value)) return invalid(field);
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`${field}.${key}`);
  return value;
}
function text(value: JsonValue | undefined, field: string, minimum = 0, maximum = MAX_TEXT): string {
  return typeof value === 'string' && value.length >= minimum && value.length <= maximum && !value.includes('\u0000') ? value : invalid(field);
}
const id = (value: JsonValue | undefined, field: string): string => text(value, field, 1, 128);
function number(value: JsonValue | undefined, field: string): number {
  const result = typeof value === 'bigint' ? Number(value) : value;
  return typeof result === 'number' && Number.isFinite(result) ? result : invalid(field);
}
function revision(value: JsonValue | undefined, field: string): number {
  const result = number(value, field); return Number.isSafeInteger(result) && result >= 0 ? result : invalid(field);
}
function boolean(value: JsonValue | undefined, field: string): boolean {return typeof value === 'boolean' ? value : invalid(field);}
function layout(value: JsonValue | undefined, field: string): KnowledgeMapLayout {return value === 'tree' || value === 'graph' ? value : invalid(field);}
function list(value: JsonValue | undefined, field: string, maximum: number): readonly JsonValue[] {
  return Array.isArray(value) && value.length <= maximum ? value : invalid(field);
}
function embedded(value: JsonValue | undefined, field: string): JsonValue {return value !== undefined && isJsonObject(value) ? value : invalid(field);}
function unique(ids: readonly string[], field: string): void {if (new Set(ids).size !== ids.length) invalid(field);}

function node(value: JsonValue, field: string): KnowledgeMapNode {
  const row = object(value, field, ['id', 'parentId', 'label', 'x', 'y', 'expanded', 'position', 'pinned', 'style', 'branch']);
  const position = row.position === undefined ? undefined : object(row.position, `${field}.position`, ['x', 'y']);
  return {id: id(row.id, `${field}.id`), parentId: row.parentId === null ? null : id(row.parentId, `${field}.parentId`),
    label: text(row.label, `${field}.label`), x: number(row.x, `${field}.x`), y: number(row.y, `${field}.y`),
    ...(row.expanded === undefined ? {} : {expanded: boolean(row.expanded, `${field}.expanded`)}),
    ...(position === undefined ? {} : {position: {x: number(position.x, `${field}.position.x`), y: number(position.y, `${field}.position.y`)}}),
    ...(row.pinned === undefined ? {} : {pinned: boolean(row.pinned, `${field}.pinned`)}),
    ...(row.style === undefined ? {} : {style: embedded(row.style, `${field}.style`)}),
    ...(row.branch === undefined ? {} : {branch: embedded(row.branch, `${field}.branch`)})};
}
function association(value: JsonValue, field: string): KnowledgeMapAssociation {
  const row = object(value, field, ['id', 'from', 'to']);
  return {id: id(row.id, `${field}.id`), from: id(row.from, `${field}.from`), to: id(row.to, `${field}.to`)};
}
function reference(value: JsonValue, field: string): KnowledgeMapReference {
  const row = object(value, field, ['id', 'kind', 'targetId', 'label', 'createdAt']), kind = row.kind;
  if (kind !== 'note' && kind !== 'map' && kind !== 'external') return invalid(`${field}.kind`);
  return {id: id(row.id, `${field}.id`), kind, targetId: text(row.targetId, `${field}.targetId`, 1, 4096),
    label: text(row.label, `${field}.label`), createdAt: text(row.createdAt, `${field}.createdAt`, 1, 64)};
}
function theme(value: JsonValue | undefined, field: string): KnowledgeMapTheme {
  const row = object(value, field, ['id', 'name', 'style']);
  return {id: id(row.id, `${field}.id`), name: text(row.name, `${field}.name`, 1, 256), style: embedded(row.style, `${field}.style`)};
}
function thumbnail(value: JsonValue, field: string): KnowledgeMapThumbnail {
  const row = object(value, field, ['layout', 'x', 'y', 'width']), width = number(row.width, `${field}.width`);
  if (width <= 0) invalid(`${field}.width`);
  return {layout: layout(row.layout, `${field}.layout`), x: number(row.x, `${field}.x`), y: number(row.y, `${field}.y`), width};
}
function record(value: JsonValue | undefined, field: string): KnowledgeMapRecord {
  const row = object(value, field, ['id', 'title', 'description', 'accent', 'createdAt', 'updatedAt', 'nodes', 'references',
    'associations', 'layout', 'settings', 'thumbnail', 'favorite', 'theme']);
  const nodes = list(row.nodes, `${field}.nodes`, MAX_NODES).map((item, index) => node(item, `${field}.nodes[${index}]`));
  if (nodes.length > 0 && !nodes.some(item => item.parentId === null)) invalid(`${field}.nodes`);
  unique(nodes.map(item => item.id), `${field}.nodes.id`);
  const references = list(row.references, `${field}.references`, MAX_LINKS).map((item, index) => reference(item, `${field}.references[${index}]`));
  unique(references.map(item => item.id), `${field}.references.id`);
  const associations = row.associations === undefined ? undefined
    : list(row.associations, `${field}.associations`, MAX_LINKS).map((item, index) => association(item, `${field}.associations[${index}]`));
  if (associations) unique(associations.map(item => item.id), `${field}.associations.id`);
  return {id: id(row.id, `${field}.id`), title: text(row.title, `${field}.title`, 1, 1024), description: text(row.description, `${field}.description`),
    accent: text(row.accent, `${field}.accent`, 0, 64), createdAt: text(row.createdAt, `${field}.createdAt`, 1, 64), updatedAt: text(row.updatedAt, `${field}.updatedAt`, 1, 64),
    nodes, references,
    ...(associations === undefined ? {} : {associations}),
    ...(row.layout === undefined ? {} : {layout: layout(row.layout, `${field}.layout`)}),
    ...(row.settings === undefined ? {} : {settings: embedded(row.settings, `${field}.settings`)}),
    ...(row.thumbnail === undefined ? {} : {thumbnail: thumbnail(row.thumbnail, `${field}.thumbnail`)}),
    ...(row.favorite === undefined ? {} : {favorite: boolean(row.favorite, `${field}.favorite`)}),
    ...(row.theme === undefined ? {} : {theme: theme(row.theme, `${field}.theme`)})};
}
/** Decodes the complete request before any storage access. */
export function decodeKnowledgeMapCommit(value: JsonValue): KnowledgeMapCommit {
  const row = object(value, 'request', ['requestId', 'changes', 'themes', 'legacyImport']);
  const changes = list(row.changes, 'changes', MAX_CHANGES).map((item, index): KnowledgeMapChange => {
    const field = `changes[${index}]`;
    if (isJsonObject(item) && item.kind === 'delete') {
      const change = object(item, field, ['kind', 'id', 'expectedRevision']);
      return {kind: 'delete', id: id(change.id, `${field}.id`), expectedRevision: revision(change.expectedRevision, `${field}.expectedRevision`)};
    }
    const change = object(item, field, ['kind', 'map', 'expectedRevision']);
    if (change.kind !== 'save') return invalid(`${field}.kind`);
    return {kind: 'save', map: record(change.map, `${field}.map`), expectedRevision: revision(change.expectedRevision, `${field}.expectedRevision`)};
  });
  unique(changes.map(change => change.kind === 'save' ? change.map.id : change.id), 'changes.id');
  const themesRow = row.themes === undefined ? undefined : object(row.themes, 'themes', ['themes', 'expectedRevision']);
  const themes = themesRow === undefined ? undefined : {
    themes: list(themesRow.themes, 'themes.themes', MAX_THEMES).map((item, index) => theme(item, `themes.themes[${index}]`)),
    expectedRevision: revision(themesRow.expectedRevision, 'themes.expectedRevision')};
  if (themes) unique(themes.themes.map(item => item.id), 'themes.id');
  const legacyImport = row.legacyImport === undefined ? false : boolean(row.legacyImport, 'legacyImport');
  return {requestId: id(row.requestId, 'requestId'), changes, legacyImport, ...(themes === undefined ? {} : {themes})};
}
