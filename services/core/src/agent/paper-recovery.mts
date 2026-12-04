// Original agent/paper_recovery.rs, c54f796: bounded unstarted receipts are recovery prompts only.
import {defineSerde, normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {AppStore} from '../storage/index.mts';
import {WorkerRetention} from './repository/catalog/worker-retention.mts';
import {checkBound, confirmScope, Error} from './reading-submission.mts';
export interface Request {conversationId: string; paperId: string; after: string | null; limit: number}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, after: {shape: {kind: 'option', item: {kind: 'uuid'}}}, limit: {shape: {kind: 'u8'}}}});
export interface Candidate {requestId: string; turnId: string; paperContextSnapshotId: string; messageExcerpt: string; createdAt: string}
export interface Page {schemaVersion: number; conversationId: string; paperId: string; items: readonly Candidate[]; nextCursor: string | null}
export const PageSerde = defineSerde<Page>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, items: {shape: {kind: 'array', item: {kind: 'struct', denyUnknown: false, fields: {requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, messageExcerpt: {shape: {kind: 'string'}}, createdAt: {shape: {kind: 'string'}}}}}}, nextCursor: {shape: {kind: 'option', item: {kind: 'uuid'}}}}});
export const agentListUnstartedPaperSubmissions = (store: AppStore, request: Request): Promise<Page> => list(store, request);
export async function list(store: AppStore, request: Request): Promise<Page> {
  validate(request); const owner = new WorkerRetention();
  try {return await owner.spawn(async () => {
    // The package that provides the kind owns the scope: the binding and the item. Core asks before it takes its connection.
    await confirmScope(store, request.conversationId, request.paperId, null);
    let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');} const db = guard.raw; let transaction = false;
    try {
      try {await db.exec('BEGIN DEFERRED'); transaction = true;} catch {throw new Error('Unavailable');}
      await checkBound(db, request.conversationId, request.paperId);
      let rows; try {rows = await db.all("select s.request_id,s.turn_id,ps.paper_context_snapshot_id,substr(json_extract(s.input_json,'$.text'),1,200) as message_excerpt,s.created_at\n             from agent_submissions s join agent_paper_submission_scopes ps on ps.conversation_id=s.conversation_id and ps.request_id=s.request_id\n             where s.conversation_id=?1 and ps.paper_id=?2 and (?3 is null or s.request_id>?3)\n             and not exists(select 1 from agent_items i where i.conversation_id=s.conversation_id\n                 and json_extract(i.payload_json,'$.payload.type')='turnStarted'\n                 and json_extract(i.payload_json,'$.payload.turnId')=s.turn_id)\n             order by s.request_id limit ?4", [request.conversationId, request.paperId, request.after, request.limit]);} catch {throw new Error('Unavailable');}
      const items: Candidate[] = [];
      for (const row of rows) {let requestId, turnId; try {if (typeof row.request_id !== 'string' || typeof row.turn_id !== 'string' || typeof row.paper_context_snapshot_id !== 'string' || typeof row.message_excerpt !== 'string' || typeof row.created_at !== 'string') throw new Error('Unavailable'); requestId = normalizeUuid(row.request_id); turnId = normalizeUuid(row.turn_id);} catch {throw new Error('Unavailable');} if (isNilUuid(requestId) || isNilUuid(turnId) || rustTrim(row.paper_context_snapshot_id) === '' || rustTrim(row.message_excerpt) === '') throw new Error('Unavailable'); items.push({requestId, turnId, paperContextSnapshotId: row.paper_context_snapshot_id, messageExcerpt: row.message_excerpt, createdAt: row.created_at});}
      try {await db.exec('COMMIT'); transaction = false;} catch {throw new Error('Unavailable');}
      return {schemaVersion: 1, conversationId: request.conversationId, paperId: request.paperId, items, nextCursor: items.length === request.limit ? items.at(-1)?.requestId ?? null : null};
    } finally {if (transaction) try {await db.exec('ROLLBACK');} catch {/* Original transaction drop cleanup. */} await guard.close();}
  });} catch (cause) {if (cause instanceof Error) throw cause; throw new Error('Unavailable');} finally {await owner[Symbol.asyncDispose]();}
}
export function validate(request: Request): void {if (isNilUuid(request.conversationId) || rustTrim(request.paperId) === '' || Buffer.byteLength(request.paperId) > 256 || request.paperId.includes('\0') || request.after !== null && isNilUuid(request.after) || request.limit < 1 || request.limit > 64) throw new Error('InvalidInput');}
