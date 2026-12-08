import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original context_session/structured.rs: structured objects share current source/resource ceilings.
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import * as objects from '../../structured-resources.mts';
import {Error} from './error.mts';
import {resource} from './resource-grants.mts';
import {parts} from './group-scope.mts';
import type {Part} from './sources.mts';
import type {InventoryAnswers} from './inventory-questions.mts';
import type {LabelAnswers} from './label-questions.mts';
import type {OwnershipAnswers} from './ownership-questions.mts';
import {TEMPLATE_CATALOG_ID} from '../../structured-resources.mts';
export {TEMPLATE_CATALOG_ID} from '../../structured-resources.mts';
export async function label(db: Connection, id: string): Promise<string> {try {return (await objects.getHeader(db, id)).title;} catch {throw new Error('SourceUnavailable');}}
export async function paperParts(db: Connection, paper: string): Promise<Part[]> {let headers; try {headers = await objects.listHeaders(db, paper);} catch {throw new Error('Unavailable');} return headers.map(value => ({resource: {kind: 'structuredObject', resourceId: value.id, access: null}, label: value.title, selected: true, access: 'readWrite'}));}
export async function belongs(db: Connection, id: string, paper: string): Promise<boolean> {try {return (await objects.getHeader(db, id)).paperId === paper;} catch {return false;}}
export async function access(db: Connection, record: SubmissionRecord, id: string, write: boolean, inventories?: InventoryAnswers, labels?: LabelAnswers, ownership?: OwnershipAnswers): Promise<boolean> {
  for (const source of record.input.context) {const selected = resource(source); if (selected === null) continue; if (source.anchor === null) throw new globalThis.Error('missing resource grant'); const anchor = decodeJsonValue(Buffer.from(source.anchor));
    let direct = (selected.kind === 'structuredObject' || selected.kind === 'templateCatalog') && selected.resourceId === id;
    if (selected.kind === 'paperPortrait') try {const header = await objects.getHeader(db, id); direct = header.kind === 'portrait' && header.paperId === selected.resourceId;} catch {direct = false;}
    if (direct && (!write || isJsonObject(anchor) && anchor.contextAccess === 'readWrite')) return true;
    if (selected.kind === 'paperGroup') {const members = await parts(db, selected, null, inventories, labels, ownership); if (members.some(part => part.selected && (!write || part.access === 'readWrite') && part.resource.kind === 'structuredObject' && part.resource.resourceId === id)) return true;}
  }
  if (id !== TEMPLATE_CATALOG_ID && accessCatalog(record, write)) {
    let header; try {header = await objects.getHeader(db, id);} catch {header = null;} if (!write && header?.kind === 'readingTemplate' && header.paperId === null && header.revision > 0n) return true;
    if (header?.kind === 'readingTemplate' && header.paperId === null && await objects.hasOwnedDraft(db, id, record.conversation_id)) return true;
  } return false;
}
export function accessCatalog(record: SubmissionRecord, write: boolean): boolean {return record.input.context.some(source => {const selected = resource(source); if (selected?.kind !== 'templateCatalog' || selected.resourceId !== TEMPLATE_CATALOG_ID) return false; if (!write) return true; try {if (source.anchor === null) return false; const anchor = decodeJsonValue(Buffer.from(source.anchor)); return isJsonObject(anchor) && anchor.contextAccess === 'readWrite';} catch {return false;}});}
