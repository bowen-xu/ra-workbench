// Original reading_note_submission.rs, c54f796: disclosure review only; no inference or note mutation.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { UserInput } from '@research-assistant/agent-api';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { SubmissionInputSerde, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import * as readingAgentContext from '../notes/linked-agent-context.mts';
import { ModelSelectionSerde, type ModelSelection, type AgentModelResolver } from './model.mts';
import { ConfigOverrideSerde, intoPatch, type ConfigOverride } from './config.mts';
import { RetrievalSelectionSerde, type RetrievalSelection } from './retrieval-context.mts';
import * as noteSubmission from './note-submission.mts';
import { Resource, Selection, type SourceReceipt } from './note-submission/source.mts';

export interface PrepareRequest {
  conversationId: string;
  requestId: string;
  text: string;
  userInput: readonly UserInput[];
  context: readingAgentContext.Request;
  retrieval: RetrievalSelection | null;
  model: ModelSelection | null;
  sessionConfig: ConfigOverride | null;
  turnConfig: ConfigOverride | null;
}
export const PrepareRequestSerde = defineSerde<PrepareRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
    userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, default: [] },
    context: { shape: readingAgentContext.RequestSerde.shape },
    retrieval: { shape: { kind: 'option', item: RetrievalSelectionSerde.shape }, default: null },
    model: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ModelSelectionSerde.shape } } },
    sessionConfig: { shape: { kind: 'option', item: ConfigOverrideSerde.shape }, default: null },
    turnConfig: { shape: { kind: 'option', item: ConfigOverrideSerde.shape }, default: null },
  },
});

export interface Receipt {
  conversationId: string;
  requestId: string;
  readingNoteId: string;
}
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    readingNoteId: { shape: { kind: 'uuid' } },
  },
});

export function intoSourceReceipt(receipt: Receipt): SourceReceipt {
  return {
    conversationId: receipt.conversationId,
    requestId: receipt.requestId,
    resource: Resource.Reading(receipt.readingNoteId),
  };
}

export class Preview {
  readonly schemaVersion = 1;
  constructor(readonly conversationId: string, readonly requestId: string, readonly readingNoteId: string, readonly turnId: string, readonly contextSnapshotId: string, readonly input: SubmissionInput) { }
  static fromRecord(record: SubmissionRecord, readingNoteId: string): Preview {
    return new Preview(record.conversation_id, record.request_id, readingNoteId, record.turn_id, record.context_snapshot_id, record.input);
  }
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    readingNoteId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    input: { shape: SubmissionInputSerde.shape },
  },
});
export const prepare = (store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<SubmissionRecord> => noteSubmission.prepareSelected(store, models, {
  userInput: request.userInput,
  conversationId: request.conversationId,
  requestId: request.requestId,
  text: request.text,
  context: Selection.Reading(request.context),
  retrieval: request.retrieval,
  model: request.model,
  sessionConfig: request.sessionConfig === null ? null : intoPatch(request.sessionConfig),
  turnConfig: request.turnConfig === null ? null : intoPatch(request.turnConfig),
});
export const restore = (store: AppStore, receipt: Receipt): Promise<SubmissionRecord> => noteSubmission.restoreSelected(store, intoSourceReceipt(receipt));

export async function agentPrepareLinkedNoteSubmission(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> {
  const id = request.context.readingNoteId;
  return Preview.fromRecord(await prepare(store, models, request), id);
}

export async function agentRestoreLinkedNoteSubmission(store: AppStore, request: Receipt): Promise<Preview> {
  return Preview.fromRecord(await restore(store, request), request.readingNoteId);
}
