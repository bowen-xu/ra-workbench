// Original agent/note_tools.rs, c54f796: inert structured proposals in the original tool journal.
import { createHash } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { RunError, ToolExecutor, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import { preview, InlineRewriteSerde, type InlineRewrite } from '../notes/agent-rewrite.mts';
import { decodeObject } from './tool-arguments.mts';
import { restore, type Receipt } from './note-submission.mts';

export const REWRITE = 'research_propose_note_rewrite';
const MAX_ARGUMENT_BYTES = 32 * 1024, MAX_RESULT_BYTES = 128 * 1024;

export interface RewriteArgs {
  sourceId: string;
  edits: readonly InlineRewrite[];
}
export const RewriteArgsSerde = defineSerde<RewriteArgs>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    sourceId: { shape: { kind: 'string' } },
    edits: { shape: { kind: 'array', item: InlineRewriteSerde.shape } },
  },
});

export function definitions(): ToolDefinition[] {
  const text: JsonValue = {
    type: 'object',
    properties: {
      type: { const: 'text' },
      text: { type: 'string' },
      styles: {
        type: 'array',
        items: { enum: ['bold', 'italic', 'underline', 'strike', 'code'] },
      },
    },
    required: ['type', 'text', 'styles'],
    additionalProperties: false,
  };
  const inline: JsonValue = {
    oneOf: [
      text,
      {
        type: 'object',
        properties: {
          type: { const: 'link' },
          href: { type: 'string' },
          content: { type: 'array', items: text },
        },
        required: ['type', 'href', 'content'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: { type: { const: 'inlineFormula' }, source: { type: 'string' } },
        required: ['type', 'source'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          type: { const: 'mention' },
          targetKind: { type: 'string', minLength: 1n },
          targetId: { type: 'string' },
          labelSnapshot: { type: 'string' },
        },
        required: ['type', 'targetKind', 'targetId', 'labelSnapshot'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          type: { const: 'inlineExtension' },
          extensionId: { type: 'string', minLength: 1n },
          extensionLabel: { type: 'string' },
          payloadJson: { type: 'string' },
          fallbackText: { type: 'string' },
        },
        required: ['type', 'extensionId', 'extensionLabel', 'payloadJson', 'fallbackText'],
        additionalProperties: false,
      },
    ],
  };
  return [{
      namespace: null,
      name: REWRITE,
      description: 'Propose rewrites of 1–32 existing inline text blocks in a frozen note source. Supply complete inline content, preserving every link and mention target and its occurrence count. Read the frozen source first. Does not save or apply changes; the returned proposal remains unapplied. No asset, table, reference block or structure edits. Arguments <=32 KiB; preview <=128 KiB.',
      parameters: {
        type: 'object',
        properties: {
          sourceId: { type: 'string' },
          edits: {
            type: 'array',
            minItems: 1n,
            maxItems: 32n,
            items: {
              type: 'object',
              properties: {
                blockId: { type: 'string' },
                content: {
                  type: 'object',
                  properties: { kind: { const: 'inline' }, items: { type: 'array', items: inline } },
                  required: ['kind', 'items'],
                  additionalProperties: false,
                },
              },
              required: ['blockId', 'content'],
              additionalProperties: false,
            },
          },
        },
        required: ['sourceId', 'edits'],
        additionalProperties: false,
      },
    }];
}

export function evaluate(record: SubmissionRecord, call: ToolCall): string {
  if (call.name !== REWRITE || encodeCanonicalJsonValue(call.arguments).length > MAX_ARGUMENT_BYTES) {
    throw new RunError('ToolRejected');
  }
  const args = decodeObject(call.arguments, 'Provide sourceId and edits using the declared note rewrite schema.', RewriteArgsSerde);
  const source = record.input.context.find(source => source.sourceId === args.sourceId);
  if (source === undefined)
    throw new RunError('ToolRejected');
  let edits;
  try {
    edits = preview(source, args.edits);
  } catch {
    throw new RunError('ToolRejected');
  }
  const identity: JsonValue = [
    record.conversation_id,
    record.turn_id,
    record.context_snapshot_id,
    call.callId,
    call.arguments,
  ];
  const result = {
    schemaVersion: 1n,
    kind: 'noteInlineRewrite',
    status: 'proposed',
    proposalId: 'note-rewrite:' + createHash('sha256').update(encodeCanonicalJsonValue(identity)).digest('hex'),
    conversationId: record.conversation_id,
    turnId: record.turn_id,
    contextSnapshotId: record.context_snapshot_id,
    sourceId: source.sourceId,
    pageId: source.resourceId,
    revision: source.revision,
    anchor: source.anchor,
    edits: edits.map(edit => ({ ...edit })),
  };
  const output = encodeCanonicalJsonValue(result);
  if (output.length > MAX_RESULT_BYTES)
    throw new RunError('ToolRejected');
  return Buffer.from(output).toString('utf8');
}

export class NoteTools extends ToolExecutor {
  constructor(readonly store: AppStore, readonly receipt: Receipt, readonly record: SubmissionRecord) {
    super();
  }
  override validate(call: ToolCall): void {
    evaluate(this.record, call);
  }
  override async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    let saved;
    try {
      saved = await restore(this.store, this.receipt);
    } catch {
      throw new RunError('ToolRejected');
    }
    if (!ownedValueEqual(saved, this.record))
      throw new RunError('ToolRejected');
    return { content: evaluate(this.record, call), is_error: false };
  }
}
