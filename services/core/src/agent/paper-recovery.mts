// Original agent/paper_recovery.rs, c54f796: bounded unstarted receipts are recovery prompts only.
// The wire of the reading kind over the list of every kind a package provides (kind-recovery.mts).
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {AppStore} from '../storage/index.mts';
import {Error, failureOf} from './reading-submission.mts';
import {READING_KIND} from './reading-submission.mts';
import * as kind from './kind-recovery.mts';
export interface Request {conversationId: string; paperId: string; after: string | null; limit: number}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, after: {shape: {kind: 'option', item: {kind: 'uuid'}}}, limit: {shape: {kind: 'u8'}}}});
/** A prepared submission that never started. The snapshot it was saved under is the package's fact, which this list does not read. */
export interface Candidate {requestId: string; turnId: string; messageExcerpt: string; createdAt: string}
export interface Page {schemaVersion: number; conversationId: string; paperId: string; items: readonly Candidate[]; nextCursor: string | null}
export const PageSerde = defineSerde<Page>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, items: {shape: {kind: 'array', item: {kind: 'struct', denyUnknown: false, fields: {requestId: {shape: {kind: 'uuid'}}, turnId: {shape: {kind: 'uuid'}}, messageExcerpt: {shape: {kind: 'string'}}, createdAt: {shape: {kind: 'string'}}}}}}, nextCursor: {shape: {kind: 'option', item: {kind: 'uuid'}}}}});
export const agentListUnstartedPaperSubmissions = (store: AppStore, request: Request): Promise<Page> => list(store, request);
export async function list(store: AppStore, request: Request): Promise<Page> {
  validate(request);
  let page: kind.Page;
  try {page = await kind.list(store, {conversationId: request.conversationId, binding: {kind: READING_KIND, resourceId: request.paperId}, after: request.after, limit: request.limit});}
  catch (cause) {throw failureOf(cause);}
  return {schemaVersion: 1, conversationId: page.conversationId, paperId: page.binding.resourceId, items: page.items, nextCursor: page.nextCursor};
}
export function validate(request: Request): void {if (isNilUuid(request.conversationId) || rustTrim(request.paperId) === '' || Buffer.byteLength(request.paperId) > 256 || request.paperId.includes('\0') || request.after !== null && isNilUuid(request.after) || request.limit < 1 || request.limit > 64) throw new Error('InvalidInput');}
