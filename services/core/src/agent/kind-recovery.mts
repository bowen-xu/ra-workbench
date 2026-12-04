/** The submissions of a conversation that were prepared and never started (plan 4.5,
 * third extension point; the recovery list of one kind, c54f796, now of every kind a
 * package provides): bounded, and recovery prompts only. Which submissions of a
 * conversation these are is Core's own record — a saved submission without a turn that
 * started from it; the package that provides the conversation's kind is asked only whether
 * the conversation is still in its scope. */
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {ConversationBindingSerde, type ConversationBinding} from '@research-assistant/agent-core/conversation';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {AppStore} from '../storage/index.mts';
import {WorkerRetention} from './repository/catalog/worker-retention.mts';
import {checkBound, confirmScope} from './kind-submission.mts';
export interface Request {conversationId: string; binding: ConversationBinding; after: string | null; limit: number}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, binding: {shape: ConversationBindingSerde.shape}, after: {shape: {kind: 'option', item: {kind: 'uuid'}}}, limit: {shape: {kind: 'u8'}}}});
export interface Candidate {requestId: string; turnId: string; messageExcerpt: string; createdAt: string}
export interface Page {schemaVersion: number; conversationId: string; binding: ConversationBinding; items: readonly Candidate[]; nextCursor: string | null}
export const PageSerde = defineSerde<Page>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, binding: {shape: ConversationBindingSerde.shape}, items: {shape: {kind: 'array', item: {kind: 'struct', denyUnknown: false, fields: {requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, messageExcerpt: {shape: {kind: 'string'}}, createdAt: {shape: {kind: 'string'}}}}}}, nextCursor: {shape: {kind: 'option', item: {kind: 'uuid'}}}}});
export const agentListUnstartedSubmissions = (store: AppStore, request: Request): Promise<Page> => list(store, request);
export async function list(store: AppStore, request: Request): Promise<Page> {
  validate(request); const owner = new WorkerRetention();
  try {return await owner.spawn(async () => {
    // The package that provides the kind owns the scope: the binding and the resource. Core asks before it takes its connection.
    await confirmScope(store, request, null);
    let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');} const db = guard.raw; let transaction = false;
    try {
      try {await db.exec('BEGIN DEFERRED'); transaction = true;} catch {throw new Error('Unavailable');}
      await checkBound(db, request.conversationId, request.binding.resourceId);
      let rows; try {rows = await db.all("select s.request_id,s.turn_id,substr(json_extract(s.input_json,'$.text'),1,200) as message_excerpt,s.created_at\n             from agent_submissions s\n             where s.conversation_id=?1 and (?2 is null or s.request_id>?2)\n             and not exists(select 1 from agent_items i where i.conversation_id=s.conversation_id\n                 and json_extract(i.payload_json,'$.payload.type')='turnStarted'\n                 and json_extract(i.payload_json,'$.payload.turnId')=s.turn_id)\n             order by s.request_id limit ?3", [request.conversationId, request.after, request.limit]);} catch {throw new Error('Unavailable');}
      const items: Candidate[] = [];
      for (const row of rows) {let requestId, turnId; try {if (typeof row.request_id !== 'string' || typeof row.turn_id !== 'string' || typeof row.message_excerpt !== 'string' || typeof row.created_at !== 'string') throw new Error('Unavailable'); requestId = normalizeUuid(row.request_id); turnId = normalizeUuid(row.turn_id);} catch {throw new Error('Unavailable');} if (isNilUuid(requestId) || isNilUuid(turnId) || rustTrim(row.message_excerpt) === '') throw new Error('Unavailable'); items.push({requestId, turnId, messageExcerpt: row.message_excerpt, createdAt: row.created_at});}
      try {await db.exec('COMMIT'); transaction = false;} catch {throw new Error('Unavailable');}
      return {schemaVersion: 1, conversationId: request.conversationId, binding: structuredClone(request.binding), items, nextCursor: items.length === request.limit ? items.at(-1)?.requestId ?? null : null};
    } finally {if (transaction) try {await db.exec('ROLLBACK');} catch {/* Original transaction drop cleanup. */} await guard.close();}
  });} catch (cause) {if (cause instanceof Error) throw cause; throw new Error('Unavailable');} finally {await owner[Symbol.asyncDispose]();}
}
export function validate(request: Request): void {if (isNilUuid(request.conversationId) || rustTrim(request.binding.resourceId) === '' || Buffer.byteLength(request.binding.resourceId) > 256 || request.binding.resourceId.includes('\0') || request.after !== null && isNilUuid(request.after) || request.limit < 1 || request.limit > 64) throw new Error('InvalidInput');}
