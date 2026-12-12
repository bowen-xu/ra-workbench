// Original note_submission/source.rs, c54f796: only the host's explicit immutable selection varies.
import { decodeJsonValue, encodeCanonicalJsonValue, isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { UserInput } from '@research-assistant/agent-api';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { ContextText } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../storage/connection.mts';
import * as noteContext from '../../notes/agent-context.mts';
import * as readingContext from '../../notes/linked-agent-context.mts';
import type { NoteSessionTargetObservation } from '../../notes/linked-source-questions.mts';
import { project } from './source/text-view.mts';
import { Error, checkBinding, contextError } from '../note-submission.mts';

export * as textView from './source/text-view.mts';

export class Selection {
  private constructor(readonly kind: 'page' | 'reading', readonly request: noteContext.NoteContextRequest | readingContext.Request) { }
  static Page(request: noteContext.NoteContextRequest): Selection {
    return new Selection('page', request);
  }
  static Reading(request: readingContext.Request): Selection {
    return new Selection('reading', request);
  }
  resource(): Resource {
    return this.kind === 'page' ? Resource.Page((this.request as noteContext.NoteContextRequest).pageId) : Resource.Reading((this.request as readingContext.Request).readingNoteId);
  }
  validate(): void {
    if (this.kind === 'page') {
      noteContext.validateRequest(this.request as noteContext.NoteContextRequest);
    } else {
      readingContext.validate(this.request as readingContext.Request);
    }
  }
  async materialize(db: Connection, observed?: NoteSessionTargetObservation): Promise<ContextText> {
    const source = this.kind === 'page'
      ? await noteContext.materializeIn(db, this.request as noteContext.NoteContextRequest)
      : await readingContext.materializeIn(db, this.request as readingContext.Request, observed?.kind === 'reading' ? { record: observed.record } : undefined);
    return project(db, source);
  }
}

export async function materializeContexts(db: Connection, selection: Selection, userInput: readonly UserInput[], observed?: NoteSessionTargetObservation): Promise<ContextText[]> {
  let source;
  try {
    source = await selection.materialize(db, observed);
  } catch (cause) {
    throw contextError(cause);
  }
  const contexts = [source];
  if (selection.kind === 'page') {
    const selected = selection.request as noteContext.NoteContextRequest;
    if (selected.blockId !== null && userInput.some(item => item.type === 'mention' && item.target.kind === 'file' && item.target.resourceId === selected.pageId)) {
      let full;
      try {
        full = await project(db, await noteContext.materializeIn(db, {
          pageId: selected.pageId,
          expectedRevision: selected.expectedRevision,
          blockId: null,
        }));
      } catch (cause) {
        throw contextError(cause);
      }
      if (full.anchor !== null) {
        let value;
        try {
          value = decodeJsonValue(Buffer.from(full.anchor));
          if (value === null)
            value = {};
          if (!isJsonObject(value))
            throw new Error('Unavailable');
          value = { ...value, contextAccess: 'readOnly' };
        } catch {
          throw new Error('Unavailable');
        }
        full = { ...full, anchor: Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8') };
      }
      contexts.push(full);
    }
  }
  return contexts;
}

export class Resource {
  private constructor(readonly kind: 'page' | 'reading', private readonly resourceId: string) { }
  static Page(id: string): Resource {
    return new Resource('page', id);
  }
  static Reading(id: string): Resource {
    return new Resource('reading', id);
  }
  id(): string {
    return this.resourceId;
  }
  anchorKey(): 'pageId' | 'readingNoteId' {
    return this.kind === 'page' ? 'pageId' : 'readingNoteId';
  }
  async checkBinding(db: Connection, conversation: string, observed?: NoteSessionTargetObservation): Promise<void> {
    if (this.kind === 'page') {
      return checkBinding(db, conversation, this.resourceId, observed?.kind === 'page' ? observed.isSourced : undefined);
    }
    if (observed?.kind === 'reading') {
      if (observed.record === null)
        throw new Error('Unbound');
      let allowed;
      try {
        allowed = (await db.get("select exists(select 1 from agent_conversation_bindings b\n                    join agent_conversations c on c.id=b.conversation_id join note_pages n on n.id=?3\n                    where b.conversation_id=?1 and b.resource_kind='readingNote' and b.resource_id=?2\n                    and c.archived=0 and n.status='active') as allowed", [conversation, this.resourceId, observed.record.pageId]))?.allowed;
      } catch {
        throw new Error('Unavailable');
      }
      if (!Boolean(allowed))
        throw new Error('Unbound');
      return;
    }
    let allowed;
    try {
      allowed = (await db.get("select exists(select 1 from agent_conversation_bindings b\n                    join agent_conversations c on c.id=b.conversation_id join reading_note_sources s on s.block_id=b.resource_id join note_pages n on n.id=s.page_id\n                    where b.conversation_id=?1 and b.resource_kind='readingNote' and b.resource_id=?2\n                    and c.archived=0 and n.status='active') as allowed", [conversation, this.resourceId]))?.allowed;
    } catch {
      throw new Error('Unavailable');
    }
    if (!Boolean(allowed))
      throw new Error('Unbound');
  }
}

export interface SourceReceipt {
  conversationId: string;
  requestId: string;
  resource: Resource;
}
export const SourceReceipt = {
  validate(receipt: SourceReceipt): void {
    if ([receipt.conversationId, receipt.requestId, receipt.resource.id()].some(isNilUuid)) {
      throw new Error('InvalidInput');
    }
  },
  checkBinding(receipt: SourceReceipt, db: Connection, observed?: NoteSessionTargetObservation): Promise<void> {
    return receipt.resource.checkBinding(db, receipt.conversationId, observed);
  },
};
