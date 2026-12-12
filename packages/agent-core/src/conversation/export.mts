// Original conversation/export.rs at Workbench c54f796: portable transcript only.
import type { ConversationSummary } from './catalog.mts';
import type { ConversationProjection } from '../protocol/projection.mts';
import type { ConversationExport as ExportData, ExportTurn, ExportItem, ExportItemKind, ExportAttempt } from './export.wire.mts';
import { isNilUuid, rustTrim } from '../primitives.mts';

export type ConversationExport = ExportData;
export type { ExportMetadata, ExportTurn, ExportItem, ExportItemKind, ExportAttempt } from './export.wire.mts';
export { ConversationExportSerde, ExportMetadataSerde, ExportTurnSerde, ExportItemSerde, ExportItemKindSerde, ExportAttemptSerde } from './export.wire.mts';

export class ConversationExportError extends Error {
  readonly code: 'Mismatch' | 'InvalidMetadata';
  constructor(code: ConversationExportError['code']) {
    super(code === 'Mismatch' ? 'conversation export does not match its durable snapshot' : 'conversation export metadata is invalid');
    this.name = 'ConversationExportError';
    this.code = code;
  }
}

function mismatch(): never {
  throw new ConversationExportError('Mismatch');
}

export function conversationExportFromProjection(summary: ConversationSummary, projection: ConversationProjection): ExportData {
  if (summary.id !== projection.conversationId() || summary.durable_count !== projection.seq()) {
    mismatch();
  }
  if (rustTrim(summary.title) === '' || [...summary.title].length > 180 || summary.title.includes('\0') || isNilUuid(summary.id)) {
    throw new ConversationExportError('InvalidMetadata');
  }
  const turns: ExportTurn[] = [];
  for (const id of projection.turnOrder()) {
    const turn = projection.turn(id) ?? mismatch();
    const items: ExportItem[] = [];
    for (const id of turn.itemOrder) {
      const item = turn.items.get(id) ?? mismatch();
      let text = item.text;
      let kind: ExportItemKind;
      switch (item.kind.type) {
        case 'contextCompaction':
          kind = { type: 'contextCompaction' };
          break;
        case 'userMessage':
          kind = { type: 'userMessage' };
          break;
        case 'hookPrompt':
          kind = {
            type: 'hookPrompt',
            invocationId: item.kind.invocationId,
            fragments: structuredClone(item.kind.fragments),
          };
          break;
        case 'assistantMessage':
          kind = { type: 'assistantMessage' };
          break;
        case 'reasoningSummary': {
          let parts = item.kind.parts;
          if (item.reasoningDraft !== null && !item.completed) {
            const snapshot = item.reasoningDraft.snapshot();
            text = snapshot[0];
            parts = snapshot[1];
          }
          kind = { type: 'reasoningSummary', parts: structuredClone(parts) };
          break;
        }
        case 'providerNative':
          kind = { type: 'providerNative', itemType: item.kind.itemType };
          break;
        case 'toolCall':
          kind = {
            type: 'toolCall',
            callId: item.kind.callId,
            name: item.kind.name,
            namespace: item.kind.namespace,
          };
          break;
        case 'toolResult':
          kind = {
            type: 'toolResult',
            callId: item.kind.callId,
            isError: item.kind.isError,
          };
          break;
      }
      items.push({
        id,
        kind,
        text,
        completed: item.completed,
        interrupted: item.interrupted,
      });
    }
    const attempts: ExportAttempt[] = turn.attemptOrder.map(id => {
      const attempt = turn.attempts.get(id) ?? mismatch();
      return {
        id,
        requestedModel: structuredClone(attempt.requestedModel),
        actualModel: structuredClone(attempt.actualModel),
        outcome: attempt.outcome,
        inputTokens: attempt.inputTokens,
        outputTokens: attempt.outputTokens,
      };
    });
    turns.push({
      id,
      contextSnapshotId: turn.contextSnapshotId,
      model: structuredClone(turn.model),
      phase: turn.phase,
      outcome: turn.outcome,
      inputTokens: turn.inputTokens,
      outputTokens: turn.outputTokens,
      items,
      attempts,
    });
  }
  return {
    format: 'research-assistant.conversation',
    schemaVersion: 1,
    watermark: projection.seq(),
    conversation: {
      id: summary.id,
      title: summary.title,
      archived: summary.archived,
      createdAt: summary.created_at,
      updatedAt: summary.updated_at,
    },
    turns,
  };
}
export const ConversationExport = { fromProjection: conversationExportFromProjection };
