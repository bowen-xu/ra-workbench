// Original workspace_queue_admissions: discovery is not execution admission.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { SubmissionPreview, SubmissionPreviewSerde } from './workspace-submission-commands.mts';
import { CommandError } from './workspace-queue.mts';
import type { WorkspaceSubmissionService } from './workspace-submission.mts';

export interface Request {
  conversationId: string;
  resourceId: string;
  after: string | null;
  limit: number;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    after: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    limit: { shape: { kind: 'u8' } },
  },
});

export interface Item {
  inputId: string;
  expectedRevision: bigint;
  preview: SubmissionPreview;
}
export const ItemSerde = defineSerde<Item>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    inputId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    preview: { shape: { kind: 'ref', resolve: () => SubmissionPreviewSerde.shape } },
  },
});

export interface Page {
  schemaVersion: number;
  conversationId: string;
  resourceId: string;
  items: readonly Item[];
  nextCursor: string | null;
}
export const PageSerde = defineSerde<Page>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    items: { shape: { kind: 'array', item: ItemSerde.shape } },
    nextCursor: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});

export async function list(service: WorkspaceSubmissionService, request: Request): Promise<Page> {
  const nil = '00000000-0000-0000-0000-000000000000';
  if ([request.conversationId, request.resourceId, request.after].includes(nil) || request.limit === 0 || request.limit > 64) {
    throw new CommandError('Invalid');
  }
  let records;
  try {
    records = await service.listUnstartedQueueAdmissions(request.resourceId, request.conversationId, request.after, request.limit);
  } catch (cause) {
    throw CommandError.from(cause);
  }
  const items: Item[] = [];
  for (const record of records) {
    if (record.expected_revision > 9007199254740991n) {
      throw new CommandError('Corrupt');
    }
    items.push({
      inputId: record.input_id,
      expectedRevision: record.expected_revision,
      preview: SubmissionPreview.fromRecord(record.submission, request.resourceId),
    });
  }
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    resourceId: request.resourceId,
    items,
    nextCursor: items.length === request.limit ? items.at(-1)?.inputId ?? null : null,
  };
}
export const agentListUnstartedWorkspaceQueueAdmissions = list;
