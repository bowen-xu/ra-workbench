import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original context_session/resource_grants.rs: identities/permissions only; tool-time body reads.
import {createHash} from 'node:crypto';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import {getHeader} from '../../structured-resources.mts';
import {WritingScope, type WritingResourceSource} from '../writing-resources.mts';
import {Error} from './error.mts';
import * as catalog from './catalog.mts';
import * as group from './group-scope.mts';
import * as structured from './structured.mts';
import {ResourceSerde, AccessSerde, type Resource} from './sources.mts';
import {labelIdentity, type LabelAnswers} from './label-questions.mts';
import type {InventoryAnswers} from './inventory-questions.mts';
import type {OwnershipAnswers} from './ownership-questions.mts';
const encode = (value: JsonValue): string => Buffer.from(encodeCanonicalJsonValue(value)).toString();
function parse(text: string | null): Record<string, JsonValue> {if (text === null) throw new Error('InvalidInput'); try {const value = decodeJsonValue(Buffer.from(text)); if (!isJsonObject(value)) throw new Error('InvalidInput'); return {...value};} catch {throw new Error('InvalidInput');}}
export function grants(db: Connection, resources: readonly Resource[], source: WritingResourceSource | null, inventories?: InventoryAnswers, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<ContextText[]> {return grantsWithScope(db, resources, source === null ? null : WritingScope.Static(source), answers, inventories, undefined, ownership);}
export async function grantsWithScope(db: Connection, resources: readonly Resource[], source: WritingScope | null, answers?: LabelAnswers, inventories?: InventoryAnswers, origins?: Map<string, string>, ownership?: OwnershipAnswers): Promise<ContextText[]> {
  if (resources.length > 32) throw new Error('InvalidInput'); const output: ContextText[] = [];
  for (const selected of resources) {
    if (selected.kind === 'note') {let covered = false; for (const owner of resources) if (await group.noteAccess(db, owner, selected.resourceId, inventories, answers, ownership) !== null) {covered = true; break;} if (covered) continue;}
    if ((selected.kind === 'paperGroup' || selected.kind === 'noteGroup' || selected.kind === 'manuscript') && !group.isDynamic(selected)) {
      await catalog.validatePartsWithScope(db, selected, selected.resourceId, selected.parts, source, ownership); const effective = await group.partsWithScope(db, selected, source, inventories, answers, ownership);
      for (const part of effective.filter(part => part.selected)) {const rows = await grantsWithScope(db, [part.resource], source, answers, inventories, origins, ownership); output.push(...rows.map(row=>{const anchor=parse(row.anchor);anchor.contextAccess=part.access;anchor.contextOwner={kind:selected.kind==='paperGroup'?'paper':selected.kind==='manuscript'?'manuscript':'note',resourceId:selected.resourceId};return {...row,anchor:encode(anchor)};}));}
    } else {
      let display; try {display = await labelWithScope(db, selected, source, answers, ownership);} catch (cause) {if (cause instanceof Error && cause.kind === 'SourceUnavailable') continue; throw cause;}
      const compact = group.compact(selected), encoded = ResourceSerde.encode(compact), hash = createHash('sha256').update(encoded).digest('hex'); let kind: ContextText['kind'], id: string;
      switch (compact.kind) {case 'note': case 'noteGroup': kind = 'note'; id = compact.resourceId; break; case 'manuscriptFile': kind = 'manuscript'; id = compact.path; break; case 'manuscript': kind = 'manuscript'; id = compact.resourceId; break; default: kind = 'paper'; id = compact.resourceId;}
      let access = (compact.kind === 'paperGroup' || compact.kind === 'manuscript' || compact.kind === 'noteGroup') ? compact.newMemberAccess ?? 'readOnly' : compact.kind === 'structuredObject' || compact.kind === 'templateCatalog' ? compact.access ?? 'readOnly' : 'readOnly'; if (group.groupAccess(compact) === 'readOnly') access = 'readOnly';
      const anchor: Record<string, JsonValue> = {content: 'resourceGrant', resource: decodeJsonValue(encoded), contextAccess: access};
      if (compact.kind === 'structuredObject') {let header; try {header = await getHeader(db, compact.resourceId);} catch {throw new Error('SourceUnavailable');} anchor.sourceUrl = header.sourceUri; anchor.resourceKind = header.kind;}
      if (compact.kind === 'templateCatalog') anchor.sourceUrl = 'source://agents/skills/edit-structured-resources/assets/reading';
      if (compact.kind === 'manuscript' || compact.kind === 'manuscriptFile') anchor.manuscriptId = compact.resourceId; if (compact.kind === 'manuscriptFile') anchor.path = compact.path;
      const sourceId = 'resource:' + hash;
      if (origins !== undefined && !output.some(row => row.sourceId === sourceId)) origins.set(sourceId, labelIdentity(selected));
      output.push({sourceId, kind, resourceId: id, revision: 'grant:' + hash, anchor: encode(anchor), text: encode({label: display, readWith: 'research_find_sources, research_list_sources, research_read_source, research_search_sources', content: 'Available current resource; body not loaded.'})});
    }
    if (output.length > 256) throw new Error('Budget');
  }
  const seen = new Set<string>(); return output.filter(row => {if (seen.has(row.sourceId)) return false; seen.add(row.sourceId); return true;});
}
export function label(db: Connection, selected: Resource, source: WritingResourceSource | null, answers?: LabelAnswers): Promise<string> {return labelWithScope(db, selected, source === null ? null : WritingScope.Static(source), answers);}
export async function labelWithScope(db: Connection, selected: Resource, source: WritingScope | null, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<string> {
  if (selected.kind === 'structuredObject') return structured.label(db, selected.resourceId); if (selected.kind === 'templateCatalog') {if (selected.resourceId !== structured.TEMPLATE_CATALOG_ID) throw new Error('InvalidInput'); return '全局阅读模板（新建草稿）';}
  if ('path' in selected && (selected.path.startsWith('/') || selected.path.includes('\\') || selected.path.split('/').some(part => part === '' || part === '.' || part === '..'))) throw new Error('InvalidInput');
  let row: Record<string, unknown> | undefined, observationFailure: Error | undefined;
  const observed = answers?.has(labelIdentity(selected)) ?? false;
  if (observed) {const value = answers!.get(labelIdentity(selected)); if (value instanceof Error) observationFailure = value; else row = value === null ? undefined : {label: value};}
  try {
    if (!observed) switch (selected.kind) {
      case 'paper': row = await db.get("select a.display_name as label from attachments a join bibliographic_items i on i.id=a.item_id where i.id=?1 and i.trashed_at is null and a.attachment_kind='pdf' and (?2 is null or a.id=?2) order by a.created_at,a.id limit 1", [selected.resourceId, selected.attachmentId]); break;
      case 'paperGroup': case 'paperMetadata': case 'paperPortrait': case 'paperNotes': row = await db.get('select title as label from bibliographic_items where id=?1 and trashed_at is null', [selected.resourceId]); break;
      case 'note': case 'noteGroup': row = await db.get("select title as label from note_pages where id=?1 and status='active'", [selected.resourceId]); break;
      case 'manuscript': row = await db.get("select title as label from manuscripts where id=?1 and status='active'", [selected.resourceId]); break;
      case 'manuscriptFile': row = await db.get("select f.relative_path as label from manuscript_files f join manuscripts m on m.id=f.manuscript_id where m.id=?1 and m.status='active' and f.relative_path=?2 and f.file_kind in ('tex','bib','style')", [selected.resourceId, selected.path]); break;
    }
  } catch (cause) {if (cause instanceof Error && cause.kind === 'InvalidInput') throw cause; row = undefined;}
  if (group.isDynamic(selected) && (selected.kind === 'paperGroup' || selected.kind === 'manuscript' || selected.kind === 'noteGroup')) await catalog.validatePartsWithScope(db, selected, selected.resourceId, selected.parts, source, ownership);
  if (observationFailure !== undefined) throw observationFailure;
  if (row === undefined || typeof row.label !== 'string') throw new Error('SourceUnavailable'); if (selected.kind === 'paperNotes' && !await catalog.validExclusions(db, selected.resourceId, selected.excludedNoteIds, ownership)) throw new Error('InvalidInput'); return row.label;
}
export function resource(source: ContextText): Resource | null {try {const anchor = parse(source.anchor); if (anchor.content !== 'resourceGrant') return null; return ResourceSerde.decode(encodeCanonicalJsonValue(anchor.resource??null));} catch {return null;}}
export async function noteReference(db: Connection, context: readonly ContextText[], page: string, inventories?: InventoryAnswers, origins?: ReadonlyMap<string, string>, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<ContextText | null> {
  for (const source of context) {const selected = resource(source); if (selected === null) continue; let access;
    const original = origins?.get(source.sourceId), observed = original === undefined ? undefined : inventories?.get(original);
    const current = origins === undefined ? inventories : observed === undefined ? undefined : new Map([[labelIdentity(selected), observed]]);
    const observedLabel = original === undefined ? undefined : answers?.get(original);
    const currentLabels = origins === undefined ? answers : observedLabel === undefined ? undefined : new Map([[labelIdentity(selected), observedLabel]]);
    if (selected.kind === 'paperNotes' && !selected.excludedNoteIds.includes(page) && (await catalog.paperNotePages(db, selected.resourceId, ownership)).some(([id]) => id === page)) {try {access = AccessSerde.decode(encodeCanonicalJsonValue(parse(source.anchor).contextAccess??null));} catch {throw new Error('InvalidInput');}} else access = await group.noteAccess(db, selected, page, current, currentLabels, ownership);
    if (access === null) continue; const identity = (await grants(db, [{kind: 'note', resourceId: page}], null))[0]; if (identity === undefined) throw new Error('SourceUnavailable'); const anchor = parse(identity.anchor); anchor.contextAccess = access; return {...identity, anchor: encode(anchor)};
  } return null;
}
