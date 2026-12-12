// Original agent/note_commands.rs, c54f796: disclosure commands never start a turn.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { SubmissionInputSerde, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import type { AgentModelResolver } from './model.mts';
import * as submission from './note-submission.mts';
import * as recovery from './note-submission/recovery.mts';

export class Preview {
  readonly schemaVersion = 1;
  constructor(readonly conversationId: string, readonly requestId: string, readonly pageId: string, readonly turnId: string, readonly contextSnapshotId: string, readonly input: SubmissionInput) { }
  static fromRecord(record: SubmissionRecord, pageId: string): Preview {
    return new Preview(record.conversation_id, record.request_id, pageId, record.turn_id, record.context_snapshot_id, record.input);
  }
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    pageId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    input: { shape: SubmissionInputSerde.shape },
  },
});

export async function agentPrepareNoteSubmission(store: AppStore, models: AgentModelResolver, request: submission.PrepareRequest): Promise<Preview> {
  const page = request.context.pageId;
  return Preview.fromRecord(await submission.prepare(store, models, request), page);
}

export async function agentRestoreNoteSubmission(store: AppStore, request: submission.Receipt): Promise<Preview> {
  return Preview.fromRecord(await submission.restore(store, request), request.pageId);
}
export const agentListUnstartedNoteSubmissions = (store: AppStore, request: recovery.Request): Promise<recovery.Page> => recovery.list(store, request);
