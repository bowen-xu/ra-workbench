// Original writing_queue_admissions.rs: discovery is not execution admission.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {SubmissionPreview, SubmissionPreviewSerde} from './writing-commands.mts';
import {CommandError} from './writing-queue.mts';
import type {WritingSubmissionService} from './writing-submission.mts';
export interface Request {conversationId: string; manuscriptId: string; after: string | null; limit: number}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, manuscriptId: {shape: {kind: 'uuid'}}, after: {shape: {kind: 'option', item: {kind: 'uuid'}}}, limit: {shape: {kind: 'u8'}}}});
export interface Item {inputId: string; expectedRevision: bigint; preview: SubmissionPreview}
export const ItemSerde = defineSerde<Item>({kind: 'struct', denyUnknown: false, fields: {inputId: {shape: {kind: 'uuid'}}, expectedRevision: {shape: {kind: 'u64'}}, preview: {shape: SubmissionPreviewSerde.shape}}});
export interface Page {schemaVersion: number; conversationId: string; manuscriptId: string; items: readonly Item[]; nextCursor: string | null}
export const PageSerde = defineSerde<Page>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, manuscriptId: {shape: {kind: 'uuid'}}, items: {shape: {kind: 'array', item: ItemSerde.shape}}, nextCursor: {shape: {kind: 'option', item: {kind: 'uuid'}}}}});
export async function list(service: WritingSubmissionService, request: Request): Promise<Page> {const nil = '00000000-0000-0000-0000-000000000000'; if ([request.conversationId, request.manuscriptId, request.after].includes(nil) || request.limit === 0 || request.limit > 64) throw new CommandError('Invalid'); let records; try {records = await service.listUnstartedQueueAdmissions(request.manuscriptId, request.conversationId, request.after, request.limit);} catch (cause) {throw CommandError.from(cause);} const items: Item[] = []; for (const record of records) {if (record.expectedRevision > 9_007_199_254_740_991n) throw new CommandError('Corrupt'); items.push({inputId: record.inputId, expectedRevision: record.expectedRevision, preview: SubmissionPreview.fromRecord(record.submission, request.manuscriptId)});} return {schemaVersion: 1, conversationId: request.conversationId, manuscriptId: request.manuscriptId, items, nextCursor: items.length === request.limit ? items.at(-1)?.inputId ?? null : null};}
export const agentListUnstartedWritingQueueAdmissions = list;
