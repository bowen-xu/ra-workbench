// Original core/notes/agent_context.rs, Workbench c54f796.
import {createHash} from 'node:crypto';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import type {NoteDocumentBlock, NoteDocumentSnapshot} from './model.mts';
import {NoteDocumentBlockSerde} from './model.mts';
import {loadDocumentFrom} from './document-repository.mts';
import {validateDocument} from './document-validation.mts';
import {jsonString, readInteger, type SqlRow} from './sql-values.mts';

export const MAX_BYTES = 8 * 1024 * 1024;
export interface NoteContextRequest {readonly pageId: string; readonly expectedRevision: bigint; readonly blockId: string | null}
export const NoteContextRequestSerde = defineSerde<NoteContextRequest>({kind: 'struct', denyUnknown: true, fields: {
  pageId: {shape: {kind: 'uuid'}}, expectedRevision: {shape: {kind: 'i64'}}, blockId: {shape: {kind: 'option', item: {kind: 'string'}}},
}});
const MESSAGES = {InvalidInput: 'invalid note context selection', Conflict: 'note context changed; refresh its snapshot',
  Unavailable: 'note context unavailable or invalid', Budget: 'note context exceeds its budget'} as const;
export class NoteContextError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {super(MESSAGES[kind]); this.name = 'NoteContextError';}
  toJSON(): string {return this.kind.slice(0,1).toLowerCase() + this.kind.slice(1);}
}
export interface NoteContextPreview {readonly schemaVersion: number; readonly source: ContextText}
export function validateRequest(request: NoteContextRequest): void {
  if (request.pageId === '00000000-0000-0000-0000-000000000000' || request.expectedRevision < 0n
    || request.blockId !== null && (request.blockId.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === '' || Buffer.byteLength(request.blockId) > 128 || request.blockId.includes('\0'))) {
    throw new NoteContextError('InvalidInput');
  }
}
export async function agentPreviewNoteContext(store: AppStore, request: NoteContextRequest): Promise<NoteContextPreview> {
  return {schemaVersion: 1, source: await materialize(store, request)};
}
/** Local preview only. The caller must separately authorize resource scope and model disclosure. */
export async function materialize(store: AppStore, request: NoteContextRequest): Promise<ContextText> {
  validateRequest(request);
  try {return await store.query(async db => {
    try {await db.exec('BEGIN DEFERRED');} catch {throw new NoteContextError('Unavailable');}
    try {return await materializeIn(db, request);}
    finally {try {await db.exec('ROLLBACK');} catch { /* Original read Transaction Drop ignores rollback failure. */ }}
  });} catch (cause) {if (cause instanceof NoteContextError) throw cause; throw new NoteContextError('Unavailable');}
}
function countBlocks(blocks: readonly NoteDocumentBlock[]): bigint {return blocks.reduce((count, block) => count + 1n + countBlocks(block.children), 0n);}
function find(blocks: readonly NoteDocumentBlock[], id: string): NoteDocumentBlock | undefined {
  for (const block of blocks) {if (block.id === id) return block; const nested = find(block.children, id); if (nested !== undefined) return nested;} return undefined;
}
/** Caller owns one transaction through evidence checks and any following snapshot insertion. */
export async function materializeIn(connection: Connection, request: NoteContextRequest): Promise<ContextText> {
  validateRequest(request); const pageId = request.pageId;
  let count: bigint, bytes: bigint, invalid: bigint;
  try {
    const row = await connection.get(`select count(*) as count, coalesce(sum(length(cast(props_json as blob)) + length(cast(content_json as blob))),0) as bytes,
         coalesce(sum(case when schema_version<>1 or json_valid(props_json)=0 or json_valid(content_json)=0
         or (parent_block_id is not null and not exists(select 1 from note_blocks p
             where p.id=b.parent_block_id and p.page_id=b.page_id and p.scope_kind='page' and p.status='active'))
         then 1 else 0 end),0) as invalid
         from note_blocks b where page_id=?1 and scope_kind='page' and status='active'`, [pageId]) as SqlRow;
    count = readInteger(row, 'count'); bytes = readInteger(row, 'bytes'); invalid = readInteger(row, 'invalid');
  } catch {throw new NoteContextError('Unavailable');}
  if (bytes > BigInt(MAX_BYTES) || count > 20_000n) throw new NoteContextError('Budget');
  if (invalid !== 0n) throw new NoteContextError('Unavailable');
  let reachable: bigint;
  try {const row = await connection.get(`with recursive tree(id,depth) as (
          select id,1 from note_blocks where page_id=?1 and scope_kind='page' and status='active' and parent_block_id is null
          union all select b.id,t.depth+1 from note_blocks b join tree t on b.parent_block_id=t.id
          where b.page_id=?1 and b.scope_kind='page' and b.status='active' and t.depth<64
         ) select count(*) as count from tree`, [pageId]) as SqlRow; reachable = readInteger(row, 'count');}
  catch {throw new NoteContextError('Unavailable');}
  if (reachable !== count) throw new NoteContextError('Unavailable');
  let snapshot: NoteDocumentSnapshot;
  try {snapshot = await loadDocumentFrom(connection, pageId);} catch {throw new NoteContextError('Unavailable');}
  if (snapshot.page.status !== 'active') throw new NoteContextError('Unavailable');
  if (snapshot.page.revision !== request.expectedRevision) throw new NoteContextError('Conflict');
  try {validateDocument(snapshot.document);} catch {throw new NoteContextError('Unavailable');}
  if (countBlocks(snapshot.document.blocks) !== count) throw new NoteContextError('Unavailable');
  let blocks = snapshot.document.blocks;
  if (request.blockId !== null) {const block = find(blocks, request.blockId); if (block === undefined) throw new NoteContextError('Conflict'); blocks = [block];}
  let text: string, identity: string, anchor: string;
  try {
    text = jsonString({schemaVersion: 1n, pageId, title: snapshot.page.title, pageRevision: snapshot.page.revision,
      blocks: blocks.map(block => writeShape(NoteDocumentBlockSerde.shape, block))});
    identity = jsonString([request.pageId, request.blockId]);
    anchor = jsonString({schemaVersion: 1n, pageId, pageRevision: snapshot.page.revision, blockId: request.blockId});
  } catch {throw new NoteContextError('Unavailable');}
  if (Buffer.byteLength(text) > MAX_BYTES) throw new NoteContextError('Budget');
  return {sourceId: `note:${createHash('sha256').update(identity).digest('hex')}`, kind: 'note', resourceId: pageId,
    revision: `revision:${snapshot.page.revision}:sha256:${createHash('sha256').update(text).digest('hex')}`, anchor, text};
}
