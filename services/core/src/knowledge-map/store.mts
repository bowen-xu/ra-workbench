import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {DatabaseGuard} from '../data-interface/database.mts';
import {run as guarded} from '../data-interface/guarded-transaction.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection, SqlRow} from '../storage/connection.mts';
import {decodeKnowledgeMapCommit, KnowledgeMapError, type KnowledgeMapCommit, type KnowledgeMapRecord} from './model.mts';

/** Receipts answer a retry whose first reply was lost. Older ones are dropped. */
const RECEIPT_LIMIT = 256;
const toText = (value: JsonValue): string => new TextDecoder().decode(encodeJsonValue(value));
const fromText = (value: string): JsonValue => decodeJsonValue(new TextEncoder().encode(value));
const flag = (value: boolean | undefined): number | null => value === undefined ? null : value ? 1 : 0;

function storage(cause: unknown, phase: string, outcome: 'notStarted' | 'rolledBack' | 'unknown'): KnowledgeMapError {
  const database = SafeDatabaseError.sql(phase, cause).toJSON();
  return new KnowledgeMapError('knowledge_map_storage_error', outcome === 'unknown'
    ? '知识地图的保存结果未确认，请重新载入后核对。' : '知识地图存储操作失败。', outcome, {phase, databaseError: database}, {cause});
}
function corrupt(column: string): never {
  throw new KnowledgeMapError('knowledge_map_storage_error', '知识地图存储内容无法读取。', 'notStarted', {phase: 'read', column});
}
function text(row: SqlRow, column: string): string {const value = row[column]; return typeof value === 'string' ? value : corrupt(column);}
function optionalText(row: SqlRow, column: string): string | undefined {return row[column] === null ? undefined : text(row, column);}
function number(row: SqlRow, column: string): number {
  const value = row[column], result = typeof value === 'bigint' ? Number(value) : value;
  return typeof result === 'number' && Number.isFinite(result) ? result : corrupt(column);
}
function optionalNumber(row: SqlRow, column: string): number | undefined {return row[column] === null ? undefined : number(row, column);}
function optionalFlag(row: SqlRow, column: string): boolean | undefined {const value = optionalNumber(row, column); return value === undefined ? undefined : value === 1;}
function json(row: SqlRow, column: string): JsonValue {try {return fromText(text(row, column));} catch {return corrupt(column);}}
function optionalJson(row: SqlRow, column: string): JsonValue | undefined {return row[column] === null ? undefined : json(row, column);}
function present(entries: Readonly<Record<string, JsonValue | undefined>>): Record<string, JsonValue> {
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined));
}
function grouped(rows: readonly SqlRow[], decode: (row: SqlRow) => JsonValue): Map<string, JsonValue[]> {
  const result = new Map<string, JsonValue[]>();
  for (const row of rows) {const key = text(row, 'map_id'), values = result.get(key); if (values) values.push(decode(row)); else result.set(key, [decode(row)]);}
  return result;
}

async function read(db: Connection): Promise<JsonValue> {
  const state = await db.get('select legacy_imported, themes_revision from knowledge_map_state where singleton = 1');
  if (state === undefined) return corrupt('knowledge_map_state');
  const maps = await db.all('select * from knowledge_maps order by updated_at desc, id');
  const nodes = grouped(await db.all('select * from knowledge_map_nodes order by map_id, ordinal'), row => {
    const x = optionalNumber(row, 'graph_x'), y = optionalNumber(row, 'graph_y');
    return {id: text(row, 'id'), parentId: optionalText(row, 'parent_id') ?? null, label: text(row, 'label'), x: number(row, 'x'), y: number(row, 'y'),
      ...present({expanded: optionalFlag(row, 'expanded'), pinned: optionalFlag(row, 'pinned'), style: optionalJson(row, 'style_json'),
        branch: optionalJson(row, 'branch_json'), position: x === undefined || y === undefined ? undefined : {x, y}})};
  });
  const associations = grouped(await db.all('select * from knowledge_map_associations order by map_id, ordinal'), row =>
    ({id: text(row, 'id'), from: text(row, 'from_node'), to: text(row, 'to_node')}));
  const references = grouped(await db.all('select * from knowledge_map_references order by map_id, ordinal'), row =>
    ({id: text(row, 'id'), kind: text(row, 'kind'), targetId: text(row, 'target_id'), label: text(row, 'label'), createdAt: text(row, 'created_at')}));
  const themes = await db.all('select * from knowledge_map_themes order by ordinal');
  return {
    legacyImported: number(state, 'legacy_imported') === 1,
    themes: {revision: number(state, 'themes_revision'), themes: themes.map(row => ({id: text(row, 'id'), name: text(row, 'name'), style: json(row, 'style_json')}))},
    maps: maps.map(row => {
      const id = text(row, 'id'), thumbnailLayout = optionalText(row, 'thumbnail_layout'), links = associations.get(id);
      return {revision: number(row, 'revision'), map: {id, title: text(row, 'title'), description: text(row, 'description'), accent: text(row, 'accent'),
        createdAt: text(row, 'created_at'), updatedAt: text(row, 'updated_at'), nodes: nodes.get(id) ?? [], references: references.get(id) ?? [],
        ...present({associations: links, layout: optionalText(row, 'layout'), settings: optionalJson(row, 'settings_json'),
          favorite: optionalFlag(row, 'favorite'), theme: optionalJson(row, 'theme_json'),
          thumbnail: thumbnailLayout === undefined ? undefined
            : {layout: thumbnailLayout, x: number(row, 'thumbnail_x'), y: number(row, 'thumbnail_y'), width: number(row, 'thumbnail_width')}})}};
    }),
  };
}

function conflict(message: string, details: Readonly<Record<string, JsonValue>>): KnowledgeMapError {
  return new KnowledgeMapError('knowledge_map_revision_conflict', message, 'rolledBack', details);
}
async function currentRevision(db: Connection, id: string): Promise<number> {
  const row = await db.get('select revision from knowledge_maps where id = ?1', id);
  return row === undefined ? 0 : number(row, 'revision');
}
async function requireRevision(db: Connection, id: string, expected: number): Promise<number> {
  const current = await currentRevision(db, id);
  if (current !== expected) throw conflict('知识地图已在别处更新，本次修改未写入。', {mapId: id, expectedRevision: expected, currentRevision: current});
  return current;
}
async function saveMap(db: Connection, map: KnowledgeMapRecord, expected: number): Promise<number> {
  const revision = await requireRevision(db, map.id, expected) + 1, thumbnail = map.thumbnail;
  const values = [map.id, map.title, map.description, map.accent, map.layout ?? null, map.settings === undefined ? null : toText(map.settings),
    thumbnail?.layout ?? null, thumbnail?.x ?? null, thumbnail?.y ?? null, thumbnail?.width ?? null, flag(map.favorite),
    map.theme === undefined ? null : toText({id: map.theme.id, name: map.theme.name, style: map.theme.style}), revision, map.createdAt, map.updatedAt];
  if (expected === 0) {
    await db.run('insert into knowledge_maps (id, title, description, accent, layout, settings_json, thumbnail_layout, thumbnail_x, thumbnail_y, thumbnail_width, favorite, theme_json, revision, created_at, updated_at) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)', ...values);
  } else {
    await db.run('update knowledge_maps set title = ?2, description = ?3, accent = ?4, layout = ?5, settings_json = ?6, thumbnail_layout = ?7, thumbnail_x = ?8, thumbnail_y = ?9, thumbnail_width = ?10, favorite = ?11, theme_json = ?12, revision = ?13, created_at = ?14, updated_at = ?15 where id = ?1', ...values);
    for (const table of ['knowledge_map_nodes', 'knowledge_map_associations', 'knowledge_map_references']) await db.run(`delete from ${table} where map_id = ?1`, map.id);
  }
  for (const [ordinal, node] of map.nodes.entries()) await db.run('insert into knowledge_map_nodes (map_id, id, ordinal, parent_id, label, x, y, expanded, graph_x, graph_y, pinned, style_json, branch_json) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)',
    map.id, node.id, ordinal, node.parentId, node.label, node.x, node.y, flag(node.expanded), node.position?.x ?? null, node.position?.y ?? null, flag(node.pinned),
    node.style === undefined ? null : toText(node.style), node.branch === undefined ? null : toText(node.branch));
  for (const [ordinal, link] of (map.associations ?? []).entries()) await db.run('insert into knowledge_map_associations (map_id, id, ordinal, from_node, to_node) values (?1, ?2, ?3, ?4, ?5)',
    map.id, link.id, ordinal, link.from, link.to);
  for (const [ordinal, item] of map.references.entries()) await db.run('insert into knowledge_map_references (map_id, id, ordinal, kind, target_id, label, created_at) values (?1, ?2, ?3, ?4, ?5, ?6, ?7)',
    map.id, item.id, ordinal, item.kind, item.targetId, item.label, item.createdAt);
  return revision;
}
/** Runs inside the caller's transaction. */
async function apply(db: Connection, request: KnowledgeMapCommit): Promise<JsonValue> {
  const state = await db.get('select legacy_imported, themes_revision from knowledge_map_state where singleton = 1');
  if (state === undefined) return corrupt('knowledge_map_state');
  const imported = number(state, 'legacy_imported') === 1;
  if (request.legacyImport && imported) throw new KnowledgeMapError('knowledge_map_already_imported', '浏览器中的知识地图已经导入过。', 'rolledBack');
  const saved: JsonValue[] = [], deleted: JsonValue[] = [];
  for (const change of request.changes) {
    if (change.kind === 'save') {saved.push({id: change.map.id, revision: await saveMap(db, change.map, change.expectedRevision)}); continue;}
    await requireRevision(db, change.id, change.expectedRevision);
    await db.run('delete from knowledge_maps where id = ?1', change.id);
    deleted.push(change.id);
  }
  let themesRevision = number(state, 'themes_revision');
  if (request.themes) {
    if (themesRevision !== request.themes.expectedRevision) throw conflict('主题库已在别处更新，本次修改未写入。',
      {themes: true, expectedRevision: request.themes.expectedRevision, currentRevision: themesRevision});
    themesRevision++;
    await db.run('delete from knowledge_map_themes');
    for (const [ordinal, theme] of request.themes.themes.entries())
      await db.run('insert into knowledge_map_themes (id, ordinal, name, style_json) values (?1, ?2, ?3, ?4)', theme.id, ordinal, theme.name, toText(theme.style));
  }
  await db.run('update knowledge_map_state set legacy_imported = ?1, themes_revision = ?2 where singleton = 1', imported || request.legacyImport ? 1 : 0, themesRevision);
  return {saved, deleted, themesRevision, legacyImported: imported || request.legacyImport};
}
/** One immediate transaction for all maps, the theme library and the receipt. */
async function transact(db: Connection, request: KnowledgeMapCommit, fingerprint: string): Promise<JsonValue> {
  if (db.inTransaction) throw storage(new Error('transaction already open'), 'begin', 'unknown');
  try {await db.exec('BEGIN IMMEDIATE');} catch (cause) {throw storage(cause, 'begin', db.inTransaction ? 'unknown' : 'notStarted');}
  let result: JsonValue, changed = true;
  try {
    const receipt = await db.get('select fingerprint, result_json from knowledge_map_commit_receipts where request_id = ?1', request.requestId);
    if (receipt !== undefined) {
      if (text(receipt, 'fingerprint') !== fingerprint) throw new KnowledgeMapError('knowledge_map_request_reused', '请求标识不能用于不同内容。', 'rolledBack', {requestId: request.requestId});
      result = json(receipt, 'result_json'); changed = false;
    } else {
      result = await apply(db, request);
      await db.run('insert into knowledge_map_commit_receipts (request_id, fingerprint, result_json, sequence) values (?1, ?2, ?3, (select coalesce(max(sequence), 0) + 1 from knowledge_map_commit_receipts))',
        request.requestId, fingerprint, toText(result));
      await db.run('delete from knowledge_map_commit_receipts where sequence <= (select max(sequence) from knowledge_map_commit_receipts) - ?1', RECEIPT_LIMIT);
    }
  } catch (cause) {
    try {await db.exec('ROLLBACK');} catch (rollback) {throw storage(rollback, 'rollback', 'unknown');}
    if (db.inTransaction) throw storage(cause, 'rollback', 'unknown');
    throw cause instanceof KnowledgeMapError ? cause : storage(cause, 'write', 'rolledBack');
  }
  try {await db.exec(changed ? 'COMMIT' : 'ROLLBACK');}
  catch (cause) {
    if (!db.inTransaction) throw storage(cause, 'commit', 'unknown');
    try {await db.exec('ROLLBACK');} catch (rollback) {throw storage(rollback, 'rollback', 'unknown');}
    throw storage(cause, 'commit', db.inTransaction ? 'unknown' : 'rolledBack');
  }
  if (db.inTransaction) throw storage(new Error('transaction unsettled'), 'commit', 'unknown');
  return result;
}

async function withGuard<T>(store: Pick<AppStore, 'connection'>, operation: (guard: DatabaseGuard) => Promise<T>): Promise<T> {
  let guard: DatabaseGuard;
  try {guard = await store.connection();} catch (cause) {throw storage(cause, 'open', 'notStarted');}
  try {return await operation(guard);} finally {await guard.close();}
}
export async function loadKnowledgeMaps(store: Pick<AppStore, 'connection'>): Promise<JsonValue> {
  return withGuard(store, async guard => {
    try {return await read(guard.raw);} catch (cause) {throw cause instanceof KnowledgeMapError ? cause : storage(cause, 'read', 'notStarted');}
  });
}
/** A repeated request id with the same content returns the first result. */
export async function commitKnowledgeMaps(store: Pick<AppStore, 'connection'>, payload: JsonValue): Promise<JsonValue> {
  const request = decodeKnowledgeMapCommit(payload);
  const fingerprint = createHash('sha256').update(encodeCanonicalJsonValue(payload)).digest('hex');
  return withGuard(store, async guard => {
    const outcome = await guarded<{readonly ok: JsonValue} | {readonly failure: KnowledgeMapError}>(guard, async db => {
      try {return {value: {ok: await transact(db, request, fingerprint)}, unknown: false};}
      catch (cause) {
        if (!(cause instanceof KnowledgeMapError)) throw cause;
        return {value: {failure: cause}, unknown: cause.outcome === 'unknown'};
      }
    });
    if ('failure' in outcome) throw outcome.failure;
    return outcome.ok;
  });
}
