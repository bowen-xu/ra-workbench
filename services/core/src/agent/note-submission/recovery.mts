// Original note_submission/recovery.rs, c54f796: stable bounded local discovery is not execution authority.
import { defineSerde, normalizeUuid } from '@research-assistant/workbench-backend-sdk/serde';
import { toU64 } from '@research-assistant/workbench-backend-sdk/integers';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../../storage/index.mts';
import { observeNoteSessionTargetFromStore } from '../../notes/linked-source-questions.mts';
import { ConfirmationSerde, type Confirmation } from '../queue-contract.mts';
import { Error, readTransaction } from '../note-submission.mts';
import { Resource } from './source.mts';

export interface Request {
  conversationId: string;
  pageId: string;
  after: string | null;
  limit: number;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    pageId: { shape: { kind: 'uuid' } },
    after: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    limit: { shape: { kind: 'u8' } },
  },
});

export interface Candidate {
  requestId: string;
  turnId: string;
  messageExcerpt: string;
  createdAt: string;
  queue: Confirmation | null;
}
export const CandidateSerde = defineSerde<Candidate>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    requestId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    messageExcerpt: { shape: { kind: 'string' } },
    createdAt: { shape: { kind: 'string' } },
    queue: { shape: { kind: 'option', item: ConfirmationSerde.shape }, skipNone: true },
  },
});

export interface Page {
  schemaVersion: number;
  conversationId: string;
  pageId: string;
  items: readonly Candidate[];
  nextCursor: string | null;
}
export const PageSerde = defineSerde<Page>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    pageId: { shape: { kind: 'uuid' } },
    items: { shape: { kind: 'array', item: CandidateSerde.shape } },
    nextCursor: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});

export interface SelectedRequest {
  conversationId: string;
  resource: Resource;
  after: string | null;
  limit: number;
}

export interface Candidates {
  items: readonly Candidate[];
  nextCursor: string | null;
}

export async function list(store: AppStore, request: Request): Promise<Page> {
  const candidates = await listSelected(store, {
    conversationId: request.conversationId,
    resource: Resource.Page(request.pageId),
    after: request.after,
    limit: request.limit,
  });
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    pageId: request.pageId,
    items: candidates.items,
    nextCursor: candidates.nextCursor,
  };
}
export const listSelected = (store: AppStore, request: SelectedRequest): Promise<Candidates> => listSelectedKind(store, request, false);
export const listQueueSelected = (store: AppStore, request: SelectedRequest): Promise<Candidates> => listSelectedKind(store, request, true);

async function listSelectedKind(store: AppStore, request: SelectedRequest, queued: boolean): Promise<Candidates> {
  if (isNilUuid(request.conversationId) || isNilUuid(request.resource.id()) || request.after !== null && isNilUuid(request.after) || request.limit < 1 || request.limit > 64) {
    throw new Error('InvalidInput');
  }
  let observed;
  try {
    observed = await observeNoteSessionTargetFromStore(store, { kind: request.resource.kind, id: request.resource.id() });
  } catch {
    throw new Error('Unavailable');
  }
  return readTransaction(store, async (tx) => {
    await request.resource.checkBinding(tx, request.conversationId, observed);
    let rows;
    try {
      rows = await tx.all(SQL_DISCOVERY, [
        request.conversationId,
        request.resource.id(),
        request.after,
        request.limit,
        '$.' + request.resource.anchorKey(),
        request.resource.kind === 'reading' ? 'reading-note:' + request.resource.id() : null,
        queued ? 1 : 0,
      ]);
    } catch {
      throw new Error('Unavailable');
    }
    const items: Candidate[] = [];
    for (const row of rows) {
      const [id, turn, messageExcerpt, createdAt, input, revision] = Object.values(row);
      let requestId;
      let turnId;
      let queue: Confirmation | null;
      try {
        if (typeof id !== 'string' || typeof turn !== 'string' || typeof messageExcerpt !== 'string' || typeof createdAt !== 'string') {
          throw new Error('Unavailable');
        }
        requestId = normalizeUuid(id);
        turnId = normalizeUuid(turn);
        if (isNilUuid(requestId) || isNilUuid(turnId))
          throw new Error('Unavailable');
        if (!queued && input === null && revision === null) {
          queue = null;
        } else if (queued && typeof input === 'string' && (typeof revision === 'bigint' || typeof revision === 'number')) {
          const expectedRevision = toU64(revision), inputId = normalizeUuid(input);
          if (expectedRevision >= 9007199254740991n || isNilUuid(inputId)) {
            throw new Error('Unavailable');
          }
          queue = { inputId, expectedRevision };
        } else {
          throw new Error('Unavailable');
        }
      } catch {
        throw new Error('Unavailable');
      }
      items.push({
        requestId,
        turnId,
        messageExcerpt,
        createdAt,
        queue,
      });
    }
    return {
      items,
      nextCursor: items.length === request.limit ? items.at(-1)?.requestId ?? null : null,
    };
  });
}
// Fixed original discovery query bytes.
const SQL_DISCOVERY = "select s.request_id,s.turn_id,substr(json_extract(s.input_json,'$.text'),1,200),s.created_at,a.input_id,a.expected_revision\n             from agent_submissions s\n             left join agent_queue_submission_origins q on q.conversation_id=s.conversation_id and q.request_id=s.request_id\n             left join agent_input_queue_admissions a on a.conversation_id=s.conversation_id and a.request_id=s.request_id and a.input_id=q.input_id\n             where s.conversation_id=?1 and (?3 is null or s.request_id>?3)\n             and s.schema_version=1 and json_array_length(s.input_json,'$.context')=1\n             and json_extract(s.input_json,'$.context[0].kind')='note'\n             and json_extract(s.input_json,'$.context[0].resourceId')=?2\n             and json_valid(json_extract(s.input_json,'$.context[0].anchor'))\n             and json_extract(json_extract(s.input_json,'$.context[0].anchor'),?5)=?2\n             and (?6 is null or json_extract(s.input_json,'$.context[0].sourceId')=?6)\n             and ((?7=0 and q.input_id is null) or (?7=1 and a.input_id is not null))\n             and not exists(select 1 from agent_items i where i.conversation_id=s.conversation_id\n                 and json_extract(i.payload_json,'$.payload.type')='turnStarted'\n                 and json_extract(i.payload_json,'$.payload.turnId')=s.turn_id)\n             order by s.request_id limit ?4";
