// Original repository.rs. Core owns the original resource/revision/draft SQL on the supplied connection.
import {randomUUID} from 'node:crypto';
import {object} from '@research-assistant/agent-core/text-patch/address';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import {Error, decode, encode, encodeOption} from './index.mts';
import {ValidationIssueSerde, type Resource, type Draft, type ReadResult, type ValidationIssue} from './model.mts';
import * as content from './content.mts';
import * as provenance from './provenance.mts';
import {SQL} from './original-sql.mts';
import {required, optional, query, execute, text, optionalText, integer, optionalInteger, boolean, prettyEncoded} from './sql-values.mts';
export const StringArraySerde = defineSerde<string[]>({kind: 'array', item: {kind: 'string'}});
const IssuesSerde = defineSerde<ValidationIssue[]>({kind: 'array', item: {kind: 'ref', resolve: () => ValidationIssueSerde.shape}});
const sql = SQL['repository.rs']!;
export async function ensurePaperResources(db: Connection, paperId: string): Promise<Resource[]> {
  if (!await required(db, sql[0]!, [paperId], row => boolean(row, 0))) throw new Error('NotFound');
  for (const [kind, title] of [['portrait', '文献画像'], ['structuredReading', '结构化阅读']]) await execute(db, sql[1]!, [randomUUID(), kind, paperId, title]);
  return listHeaders(db, paperId);
}
export async function findByPaper(db: Connection, paper: string, kind: string): Promise<Resource> {const id = await optional(db, sql[2]!, [paper, kind], row => text(row, 0)); if (id === null) throw new Error('NotFound'); return get(db, id);}
export async function list(db: Connection, paper: string | null): Promise<Resource[]> {const ids = await query(db, sql[3]!, [paper], row => text(row, 0)), resources = []; for (const id of ids) resources.push(await get(db, id)); return resources;}
export async function getHeader(db: Connection, id: string): Promise<Resource> {
  const row = await optional(db, sql[4]!, [id], row => ({id: text(row, 0), kind: text(row, 1), paperId: optionalText(row, 2), title: text(row, 3), revision: integer(row, 4)}));
  if (row === null) throw new Error('NotFound');
  return {...row, sourceUri: resourcePath(row.paperId, row.id), content: null, reviewBaseline: null, pendingFieldIds: [], reviewedFieldIds: [], templateRef: null, draft: null};
}
export function hasOwnedDraft(db: Connection, id: string, conversation: string): Promise<boolean> {return required(db, sql[5]!, [id, conversation], row => boolean(row, 0));}
export async function getVersion(db: Connection, id: string, revision: bigint): Promise<Resource> {
  const resource = await getHeader(db, id), row = await optional(db, sql[6]!, [id, revision], row => [optionalText(row, 0), optionalText(row, 1), text(row, 2), optionalText(row, 3), optionalInteger(row, 4)] as const);
  if (row === null) throw new Error('NotFound'); resource.revision = revision; resource.content = row[0] === null ? null : {some: decode(row[0])}; resource.reviewBaseline = row[1] === null ? null : {some: decode(row[1])}; resource.reviewedFieldIds = decode(row[2], StringArraySerde);
  resource.pendingFieldIds = content.pending(resource.content, resource.reviewBaseline); resource.templateRef = row[3] === null || row[4] === null ? null : {resourceId: row[3], revision: row[4]}; return resource;
}
export async function listHeaders(db: Connection, paper: string | null): Promise<Resource[]> {const ids = await query(db, sql[7]!, [paper], row => text(row, 0)), resources = []; for (const id of ids) resources.push(await getHeader(db, id)); return resources;}
export async function get(db: Connection, id: string): Promise<Resource> {
  const row = await optional(db, sql[8]!, [id], row => ({id: text(row, 0), kind: text(row, 1), paperId: optionalText(row, 2), title: text(row, 3), revision: integer(row, 4), raw: optionalText(row, 5), baseline: optionalText(row, 6), reviewed: text(row, 7), templateId: optionalText(row, 8), templateRevision: optionalInteger(row, 9)}));
  if (row === null) throw new Error('NotFound'); const saved = row.raw === null ? null : {some: decode(row.raw)}, baseline = row.baseline === null ? null : {some: decode(row.baseline)};
  return {id: row.id, kind: row.kind, paperId: row.paperId, sourceUri: resourcePath(row.paperId, row.id), title: row.title, revision: row.revision, content: saved, reviewBaseline: baseline, pendingFieldIds: content.pending(saved, baseline), reviewedFieldIds: decode(row.reviewed, StringArraySerde), templateRef: row.templateId === null || row.templateRevision === null ? null : {resourceId: row.templateId, revision: row.templateRevision}, draft: null};
}
export async function getDraft(db: Connection, id: string, conversation: string | null): Promise<Draft | null> {
  const row = await optional(db, sql[9]!, [id, conversation ?? 'human'], row => ({id: text(row, 0), resourceId: text(row, 1), baseRevision: integer(row, 2), revision: integer(row, 3), content: text(row, 4), contentHash: text(row, 5), creatorConversationId: optionalText(row, 6), errors: text(row, 7)}));
  return row === null ? null : {...row, errors: decode(row.errors, IssuesSerde)};
}
export async function readText(db: Connection, id: string, conversation: string | null, saved: boolean): Promise<ReadResult> {
  const resource = await get(db, id), draft = saved ? null : await getDraft(db, id, conversation); let text = '';
  if (draft !== null) text = draft.content; else if (resource.content !== null) {try {text = prettyEncoded(encode(resource.content.some));} catch { /* Original serde_json::to_string_pretty(...).unwrap_or_default(). */ }}
  resource.draft = structuredClone(draft); return {resource, text, draft};
}
export async function persistRevision(db: Connection, resource: Resource, editor: string, requestedSource: string | null, protectedFields: readonly string[]): Promise<void> {
  const content = resource.content === null ? null : encode(resource.content.some), baseline = resource.reviewBaseline === null ? null : encode(resource.reviewBaseline.some), reviewed = encode(resource.reviewedFieldIds), protectedJson = encode(protectedFields);
  const inherited = requestedSource === null ? await optional(db, sql[10]!, [resource.id], row => optionalText(row, 0)) : null, source = requestedSource ?? inherited;
  await execute(db, sql[11]!, [resource.id, resource.revision, content, baseline, reviewed, protectedJson, resource.templateRef?.resourceId ?? null, resource.templateRef?.revision ?? null]);
  await execute(db, sql[12]!, [resource.id, resource.revision, content, baseline, reviewed, protectedJson, editor, source, resource.templateRef?.resourceId ?? null, resource.templateRef?.revision ?? null]);
  await provenance.persist(db, resource, requestedSource, source);
}
function resourcePath(paper: string | null, id: string): string {return paper !== null ? object('library', [paper, id]) : object('agents', ['skills', 'edit-structured-resources', 'assets', 'reading', `${id}.json`]);}
