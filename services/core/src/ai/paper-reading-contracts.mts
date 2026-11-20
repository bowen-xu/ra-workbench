// Original core/ai/paper_reading_contracts.rs, Workbench c54f796.
import type {LlmModelSelection, LlmModelSelectionDraft} from './reading-contracts.mts';
import type {PaperAiReadingAttachmentStatus, PaperAiReadingContextItem, PaperAiReadingImageRequest, PaperAiReadingRect, PaperAiReadingRegion, PaperContextAttachment, PaperContextItem, PreparedPaperContextV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import {identity} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {PrepareRequestSerde as PrepareRequestFieldsSerde} from './paper-reading-contracts.wire.mts';
import type {PrepareRequest as PrepareRequestFields} from './paper-reading-contracts.wire.mts';
import type {PaperAiReadingSessionSummary} from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import type {PaperAiReadingMessage} from '@research-assistant/workbench-backend-sdk/reading-history/contracts';
export type {PaperAiReadingAttachmentStatus, PaperAiReadingContextItem, PaperAiReadingImageRequest, PaperAiReadingRect, PaperAiReadingRegion, PaperContextAttachment, PaperContextItem};
export * from '@research-assistant/workbench-backend-sdk/paper-context-preview';
export type {PaperAiReadingSessionSummary};
export type {PaperAiReadingMessage, PaperAiReadingTurn, PaperReadingStructuredHistoryOption} from '@research-assistant/workbench-backend-sdk/reading-history/contracts';
export class PreparedPaperContext {
  constructor(readonly attachmentStatuses: readonly PaperAiReadingAttachmentStatus[], readonly contextItems: readonly PaperAiReadingContextItem[], readonly imageRequests: readonly PaperAiReadingImageRequest[], readonly textItemCount: bigint, readonly tableItemCount: bigint, readonly pictureItemCount: bigint) {}
  static from(value: PreparedPaperContextV1): PreparedPaperContext {return new PreparedPaperContext(value.attachmentStatuses, value.contextItems, value.imageRequests, value.textItemCount, value.tableItemCount, value.pictureItemCount);}
  intoReadingResult(session: PaperAiReadingSessionSummary | null, model: LlmModelSelection | null): PaperAiReadingPrepareResult {return {session, attachmentStatuses: this.attachmentStatuses, contextItems: this.contextItems, imageRequests: this.imageRequests, textItemCount: this.textItemCount, tableItemCount: this.tableItemCount, pictureItemCount: this.pictureItemCount, model};}
}
export class PaperContextSnapshot {
  constructor(readonly id: string, readonly paperId: string, readonly contextHash: string, readonly contextSchemaVersion: bigint, readonly attachments: readonly PaperContextAttachment[], readonly items: readonly PaperContextItem[], readonly createdAt: string) {}
  intoReadingResult(): PaperAiReadingPrepareResult {
    const order = new Map(this.attachments.map(value => [value.attachmentId, value.ordinal]));
    const ordered = [...this.items].sort((a, b) => {const left = order.get(a.attachmentId) ?? 9223372036854775807n, right = order.get(b.attachmentId) ?? 9223372036854775807n; return left < right ? -1 : left > right ? 1 : itemKindOrder(a.kind) - itemKindOrder(b.kind) || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id));});
    const contextItems: PaperAiReadingContextItem[] = ordered.map(value => ({id: value.id, paperId: this.paperId, attachmentId: value.attachmentId, contentSha256: value.contentSha256, parseRunId: value.parseRunId, rawRef: value.rawRef, kind: value.kind, label: value.label, pageIndex: value.pageIndex, regions: value.regions, charspan: value.charspan, sourceTextHash: value.sourceTextHash, text: value.text, tableJson: value.tableJson}));
    const imageRequests = contextItems.filter(value => value.kind === 'picture' && value.pageIndex !== null).map(value => ({contextItemId: value.id, attachmentId: value.attachmentId, pageIndex: value.pageIndex!, regions: value.regions, label: value.label}));
    return {session: null, attachmentStatuses: this.attachments.map(value => ({displayName: value.attachmentId, attachmentId: value.attachmentId, contentSha256: value.contentSha256, parseRunId: value.parseRunId, parseStatus: 'available'})), textItemCount: BigInt(contextItems.filter(value => value.kind === 'text').length), tableItemCount: BigInt(contextItems.filter(value => value.kind === 'table').length), pictureItemCount: BigInt(contextItems.filter(value => value.kind === 'picture').length), contextItems, imageRequests, model: null};
  }
}
function itemKindOrder(kind: string): number {const index = ['text', 'table', 'picture', 'group', 'key_value', 'form', 'field', 'field_region'].indexOf(kind); return index < 0 ? 255 : index;}
export interface PaperReadingSessionBootstrap {kind: string; sourceWorkflowId: string | null; sourceWorkflowRevision: bigint | null; messages: readonly PaperReadingBootstrapMessage[]; hash: string}
export class PrepareRequest {
  constructor(readonly paperId: string, readonly attachmentIds: readonly string[], readonly imageAssets: readonly PaperAiReadingImageAssetDraft[] = []) {}
  validate(): void {if (!identity(this.paperId) || this.attachmentIds.length > 64 || this.attachmentIds.some(id => !identity(id)) || new Set(this.attachmentIds).size !== this.attachmentIds.length) throw new Error('invalidInput');}
}
export const PrepareRequestSerde = defineSerde<PrepareRequest>({
  kind: 'transform', shape: PrepareRequestFieldsSerde.shape,
  decode(value) {
    const fields = value as PrepareRequestFields;
    return new PrepareRequest(fields.paperId, fields.attachmentIds, fields.imageAssets);
  }, encode: value => value,
});
export type SnapshotEvidenceRow = readonly [string, string, string, bigint, string, string];
export type SnapshotItemGeometry = readonly [string, string, string, string];

export type {PaperAiReadingPrepareResult, PaperAiReadingImageAssetDraft, PaperAiReadingTurnDraft, PaperAiReadingStreamEvent, PaperAiReadingSteerResult, PaperAiReadingCancelResult, PaperReadingBootstrapMessage, SourceLocation, Preparation} from './paper-reading-contracts.wire.mts';
import type {PaperAiReadingPrepareResult, PaperAiReadingImageAssetDraft, PaperAiReadingTurnDraft, PaperAiReadingStreamEvent, PaperAiReadingSteerResult, PaperAiReadingCancelResult, PaperReadingBootstrapMessage, SourceLocation, Preparation} from './paper-reading-contracts.wire.mts';
