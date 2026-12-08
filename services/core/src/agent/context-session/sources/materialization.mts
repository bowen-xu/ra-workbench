import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
// Original context_session/sources/materialization.rs: explicit request-local writing reader.
import type {ContextText} from '@research-assistant/agent-core/submission';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {InputSerde} from '@research-assistant/workbench-backend-sdk/writing-project';
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../../storage/connection.mts';
import type {AppStore} from '../../../storage/index.mts';
import {readText} from '../../../structured-resources.mts';
import {materializeIn} from '../../../notes/agent-context.mts';
import type {WritingContextReader} from '../../writing-context.mts';
import {contextScope} from '../../writing-resources.mts';
import {Flow} from '../../../ai/structured-resource-validation/flow.mts';
import {isWritingContextError} from '../../writing-context.mts';
import type {WritingContextError, ContextNeed} from '../../writing-context.mts';
import {Error} from '../error.mts';
import {ResourceSerde, type Resource} from '../sources.mts';
import * as catalog from '../catalog.mts';
import * as docling from '../docling-source.mts';
import * as group from '../group-scope.mts';
import {TEMPLATE_CATALOG_ID} from '../structured.mts';
import type {DescriptorAnswers} from '../descriptor-questions.mts';
import type {OwnershipAnswers} from '../ownership-questions.mts';
export class MaterializationError extends globalThis.Error {constructor(readonly kind: 'Source' | 'Writing', readonly original: Error | Flow<WritingContextError, ContextNeed>) {super(String(original));}}
function writingFlow(value: unknown): value is Flow<WritingContextError, ContextNeed> {
  if (!(value instanceof Flow)) return false;
  const flow: Flow<unknown, unknown> = value;
  if (flow.value.kind === 'fail') return isWritingContextError(flow.value.failure.error);
  try {writeShape(InputSerde.shape, flow.value.need); return true;} catch {return false;}
}
/** Classify the actual thrown Rust Result/Flow boundary without replacing its owner. */
export function writingMaterializationError(cause: unknown): MaterializationError {if (!writingFlow(cause)) throw cause; return new MaterializationError('Writing', cause);}
export async function materialize(db: Connection, store: AppStore, resources: readonly Resource[], descriptors?: DescriptorAnswers, ownership?: OwnershipAnswers): Promise<ContextText[]> {try {return await materializeWithContext(db, store, resources, null, descriptors, ownership);} catch (cause) {if (cause instanceof MaterializationError) throw cause.kind === 'Source' ? cause.original : new Error('SourceUnavailable'); throw cause;}}
export async function materializeWithContext(db: Connection, store: AppStore, resources: readonly Resource[], writing: WritingContextReader | null, descriptors?: DescriptorAnswers, ownership?: OwnershipAnswers): Promise<ContextText[]> {
  try {if (resources.length > 32) throw new Error('InvalidInput'); const selected = new Set<string>(), context: ContextText[] = [];
    for (const resource of resources) {
      let key; try {key = Buffer.from(ResourceSerde.encode(resource)).toString();} catch {throw new Error('InvalidInput');} if (selected.has(key)) throw new Error('InvalidInput'); selected.add(key);
      switch (resource.kind) {
        case 'paperGroup': case 'manuscript': case 'noteGroup': {const scope = contextScope(store.writingResourceSource(), writing); await catalog.validatePartsWithScope(db, resource, resource.resourceId, resource.parts, scope); const current = await group.partsWithScope(db, resource, scope);
          for (const part of current.filter(part => part.selected)) {const pieces = await materializeWithContext(db, store, [part.resource], writing, descriptors, ownership); for (const source of pieces) {let value: JsonValue; try {value = source.anchor === null ? {} : decodeJsonValue(Buffer.from(source.anchor));} catch {value = {};} if (value !== null && !isJsonObject(value)) throw new TypeError('cannot index a non-object source anchor'); const anchor = {...value, contextAccess: part.access, contextOwner: {kind: resource.kind === 'paperGroup' ? 'paper' : resource.kind === 'manuscript' ? 'manuscript' : 'note', resourceId: resource.resourceId}}; context.push({...source, anchor: Buffer.from(encodeCanonicalJsonValue(anchor)).toString()});}} break;
        }
        case 'paperNotes': context.push(...await catalog.readingNotes(db, store, resource.resourceId, resource.excludedNoteIds, ownership)); break;
        case 'paperMetadata': {const source = store.paperMetadataSource(); if (source === null) throw new Error('SourceUnavailable'); context.push(await catalog.metadata(db, resource.resourceId, source)); break;}
        case 'paperPortrait': {const metadata = store.paperMetadataSource(), portrait = store.paperPortraitSource(); if (metadata === null || portrait === null) throw new Error('SourceUnavailable'); context.push(await catalog.portrait(db, resource.resourceId, metadata, portrait)); break;}
        case 'structuredObject': {let value; try {value = await readText(db, resource.resourceId, null, true);} catch {throw new Error('SourceUnavailable');} context.push(catalog.source(resource.resourceId, 'structuredObject', value.text)); break;}
        case 'templateCatalog': if (resource.resourceId !== TEMPLATE_CATALOG_ID) throw new Error('InvalidInput'); context.push(catalog.source(resource.resourceId, 'templateCatalog', 'Global reading template directory. Add File creates a private draft; publication requires explicit user confirmation.')); break;
        case 'paper': context.push(...await docling.paper(db, resource.resourceId, resource.attachmentId, resource.pageIndex, descriptors, resource.kind)); break;
        case 'note': {let revision; try {const row = await db.get("select revision from note_pages where id=?1 and status='active'", [resource.resourceId]); if (row === undefined || typeof row.revision !== 'number' && typeof row.revision !== 'bigint') throw new Error('SourceUnavailable'); revision = toI64(row.revision);} catch {throw new Error('SourceUnavailable');} try {context.push(await materializeIn(db, {pageId: resource.resourceId, expectedRevision: revision, blockId: null}));} catch {throw new Error('SourceUnavailable');} break;}
        case 'manuscriptFile': {let pieces; if (writing !== null) {try {pieces = await writing.currentFile(db, store.manuscriptDirectory(), resource.resourceId, resource.path);} catch (cause) {throw writingMaterializationError(cause);}} else {try {pieces = await store.materializeCurrentWritingFileIn(db, resource.resourceId, resource.path);} catch {throw new Error('SourceUnavailable');}} context.push(...pieces); break;}
      }
      if (context.length > 256 || context.reduce((sum, source) => sum + Buffer.byteLength(source.text), 0) > 8 * 1024 * 1024) throw new Error('Budget');
    }
    const seen = new Set<string>(); return context.filter(source => {if (seen.has(source.sourceId)) return false; seen.add(source.sourceId); return true;});
  } catch (cause) {if (cause instanceof Error) throw new MaterializationError('Source', cause); throw cause;}
}
