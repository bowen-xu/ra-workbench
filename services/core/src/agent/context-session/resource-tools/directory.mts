import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original resource_tools/directory.rs: authorized current inventory, never load source bodies here.
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {Connection} from '../../../storage/connection.mts';
import {getHeader, listHeaders, hasOwnedDraft} from '../../../structured-resources.mts';
import {Error} from '../error.mts';
import {ResourceSerde, AccessSerde, type Resource} from '../sources.mts';
import {resource, grantsWithScope, labelWithScope} from '../resource-grants.mts';
import {isDynamic, partsWithScope} from '../group-scope.mts';
import {paperNotePages} from '../catalog.mts';
import {accessCatalog} from '../structured.mts';
import {encode, type ResourceTools, type Entry} from '../resource-tools.mts';
import type {LabelAnswers} from '../label-questions.mts';
import type {InventoryAnswers} from '../inventory-questions.mts';
function anchor(source: ContextText): Record<string, JsonValue> {try {if (source.anchor === null) throw new Error('InvalidInput'); const value = decodeJsonValue(Buffer.from(source.anchor)); if (!isJsonObject(value)) throw new Error('InvalidInput'); return {...value};} catch {throw new Error('InvalidInput');}}
function first<T>(values: readonly T[]): T {for (const value of values) return value; throw new Error('SourceUnavailable');}
export async function entries(this: ResourceTools, db: Connection, labels?: LabelAnswers, inventories?: InventoryAnswers): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (const source of this.record.input.context) {
    const start = entries.length; let saved; try {saved = anchor(source);} catch {saved = null;}
    const contextOwner = saved?.contextOwner;
    if (resource(source) === null && saved !== null && contextOwner !== undefined && isJsonObject(contextOwner) && contextOwner.kind === 'manuscript' && this.record.input.context.some(grant => {const selected = resource(grant); return selected?.kind === 'manuscript' && selected.newMemberAccess !== null && saved.manuscriptId === selected.resourceId;})) {
      if (typeof saved.manuscriptId !== 'string') throw new Error('InvalidInput'); let selected: Resource; try {selected = {kind: 'manuscriptFile', resourceId: normalizeUuid(saved.manuscriptId), path: source.resourceId};} catch {throw new Error('InvalidInput');} let identity; try {identity = first(await grantsWithScope(db, [selected], this.writingScope()));} catch (cause) {if (cause instanceof Error && cause.kind === 'SourceUnavailable') continue; throw cause;} const current = anchor(identity); current.contextAccess = saved.contextAccess ?? null; entries.push({identity: {...identity, sourceId: source.sourceId, anchor: encode(current)}, resource: selected, owner: typeof saved.manuscriptId === 'string' ? saved.manuscriptId : null}); continue;
    }
    await this.append(db, source, entries, labels, inventories); const scope = resource(source); let owner: string | null = null;
    if (scope?.kind === 'structuredObject') {try {const header = await getHeader(db, scope.resourceId); owner = header.paperId ?? scope.resourceId;} catch {owner = null;}} else owner = scope?.resourceId ?? null;
    for (const entry of entries.slice(start)) entry.owner = owner;
  }
  const seen = new Set<string>(), result = entries.filter(entry => {let key; try {key = entry.resource === null ? entry.identity.sourceId : Buffer.from(ResourceSerde.encode(entry.resource)).toString();} catch {key = entry.identity.sourceId;} if (seen.has(key)) return false; seen.add(key); return true;}); if (result.length > 100_000) throw new Error('Budget'); return result;
}
export async function append(this: ResourceTools, db: Connection, source: ContextText, entries: Entry[], labels?: LabelAnswers, inventories?: InventoryAnswers): Promise<void> {
  const selected = resource(source);
  if (selected !== null && isDynamic(selected)) {
    for (const part of (await partsWithScope(db, selected, this.writingScope(), inventories)).filter(part => part.selected)) for (const raw of await grantsWithScope(db, [part.resource], this.writingScope())) {const value = anchor(raw); value.contextAccess = part.access; await this.append(db, {...raw, anchor: encode(value)}, entries); if (part.resource.kind === 'note') for (const entry of entries) if (entry.resource !== null && Buffer.from(ResourceSerde.encode(entry.resource)).equals(Buffer.from(ResourceSerde.encode(part.resource)))) {const value = anchor(entry.identity); value.contextAccess = part.access; entry.identity = {...entry.identity, anchor: encode(value)};}}
    return;
  }
  if (selected?.kind === 'paperNotes') {await labelWithScope(db, selected, this.writingScope()); for (const [id] of await paperNotePages(db, selected.resourceId)) if (!selected.excludedNoteIds.includes(id)) {let note: Resource; try {note = {kind: 'note', resourceId: normalizeUuid(id)};} catch {throw new Error('Unavailable');} const identity = first(await grantsWithScope(db, [note], this.writingScope())), parent = anchor(source), value = anchor(identity); value.contextAccess = parent.contextAccess ?? null; entries.push({identity: {...identity, anchor: encode(value)}, resource: note, owner: null});} return;}
  if (selected?.kind === 'paperPortrait') {let object; try {object = (await listHeaders(db, selected.resourceId)).find(resource => resource.kind === 'portrait');} catch {throw new Error('SourceUnavailable');} if (object === undefined) throw new Error('SourceUnavailable'); let access; try {access = AccessSerde.decode(encodeCanonicalJsonValue(anchor(source).contextAccess ?? null));} catch {throw new Error('InvalidInput');} const child: Resource = {kind: 'structuredObject', resourceId: object.id, access}, identity = first(await grantsWithScope(db, [child], this.writingScope())); entries.push({identity, resource: child, owner: selected.resourceId}); return;}
  if (selected?.kind === 'templateCatalog') {
    const display = await labelWithScope(db, {kind: 'templateCatalog', resourceId: selected.resourceId, access: null}, this.writingScope()); entries.push({identity: {...source, text: encode({label: display, content: 'Global template directory; Add File creates a private draft, publication requires user confirmation.'})}, resource: {kind: 'templateCatalog', resourceId: selected.resourceId, access: null}, owner: selected.resourceId}); let headers; try {headers = await listHeaders(db, null);} catch {throw new Error('Unavailable');}
    for (const header of headers.filter(header => header.kind === 'readingTemplate' && header.paperId === null)) {let owned; try {owned = await hasOwnedDraft(db, header.id, this.record.conversation_id);} catch {throw new Error('Unavailable');} if (header.revision === 0n && !owned) continue; const child: Resource = {kind: 'structuredObject', resourceId: header.id, access: owned && accessCatalog(this.record, true) ? 'readWrite' : 'readOnly'}, identity = first(await grantsWithScope(db, [child], this.writingScope())); entries.push({identity, resource: child, owner: selected.resourceId});} return;
  }
  if (selected !== null) {const display = await labelWithScope(db, selected, this.writingScope(), labels); entries.push({identity: {...source, text: encode({label: display, resource: decodeJsonValue(ResourceSerde.encode(selected)), content: 'Current authorized resource; body not loaded.'})}, resource: selected, owner: null});} else entries.push({identity: {...source}, resource: null, owner: null});
}
