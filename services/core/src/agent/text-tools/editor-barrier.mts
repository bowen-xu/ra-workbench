// Original frontend flush/fence owner. Flush IDs, ACK membership and release are one owned lifecycle.
import { randomUUID } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { RuntimeEvents, type ApplicationEventTransport } from '../../runtime-events.mts';
import { NoteDocumentSerde, type NoteDocument } from '../../notes/model.mts';
import { PageStateSerde, type PageState } from '../../notes/text-change-set.mts';
import type { AppStore } from '../../storage/index.mts';

export interface ReviewInstall {
  baseline: NoteDocument;
  origin: string;
  requestId: string | null;
  addToHistory: boolean;
}
const ReviewInstallSerde = defineSerde<ReviewInstall>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    baseline: { shape: NoteDocumentSerde.shape },
    origin: { shape: { kind: 'string' } },
    requestId: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    addToHistory: { shape: { kind: 'bool' } },
  },
});

function released(pages: readonly PageState[], reviews: ReadonlyMap<string, ReviewInstall>): JsonValue[] {
  return pages.map(page => {
    const value = decodeJsonValue(PageStateSerde.encode(page)) as Record<string, JsonValue>;
    const review = reviews.get(page.pageId);
    return review ? { ...value, review: decodeJsonValue(ReviewInstallSerde.encode(review)) } : value;
  });
}

interface Pending {
  waiting: Set<string>;
  resolve(): void;
  reject(cause: unknown): void;
}
const uuid = defineSerde<string>({ kind: 'uuid' });
const NIL = '00000000-0000-0000-0000-000000000000';

export class Guard implements AsyncDisposable {
  private completed = false;
  private disposed = false;
  constructor(private readonly owner: EditorBarrier, readonly request: string) { }
  async complete(pages: readonly PageState[]) {
    await this.completeReview(pages, new Map());
  }
  async completeReview(pages: readonly PageState[], reviews: ReadonlyMap<string, ReviewInstall>) {
    try {
      await this.tryCompleteReview(pages, reviews);
    } catch {
      console.error(`NOTE_EDITOR_DELIVERY_UNCONFIRMED requestId=${this.request}`);
    }
  }
  async tryCompleteReview(pages: readonly PageState[], reviews: ReadonlyMap<string, ReviewInstall>) {
    try {
      if (this.owner.events) {
        await this.owner.events.emit('research-note-text-release', { requestId: this.request, pages: released(pages, reviews) });
      }
      this.completed = true;
    } finally {
      await this[Symbol.asyncDispose]();
    }
  }
  async [Symbol.asyncDispose]() {
    if (this.disposed)
      return;
    this.disposed = true;
    this.owner.pending.delete(this.request);
    if (!this.completed && this.owner.events) {
      try {
        await this.owner.events.emit('research-note-text-release', { requestId: this.request, pages: [] });
      } catch { }
    }
  }
}

export class EditorBarrier {
  readonly pending = new Map<string, Pending>();
  private readonly sessions = new Map<string, string>();
  constructor(readonly events: RuntimeEvents | null = null) { }
  static forApp(app: ApplicationEventTransport) {
    return EditorBarrier.forEvents(RuntimeEvents.forApp(app));
  }
  static forEvents(events: RuntimeEvents) {
    return new EditorBarrier(events);
  }
  async publishReviewReceipt(pages: readonly PageState[], reviews: ReadonlyMap<string, ReviewInstall>) {
    if (this.events) {
      await this.events.emit('research-note-text-receipt', { pages: released(pages, reviews) });
    }
  }
  acquire(page: string | null) {
    return this.acquirePages(page === null ? null : new Set([page]));
  }
  async acquirePages(pages: ReadonlySet<string> | null) {
    const request = randomUUID();
    const guard = new Guard(this, request);
    const sessions = [...this.sessions].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))).filter(([, page]) => pages === null || pages.has(page));
    if (sessions.length === 0)
      return guard;
    let resolve!: () => void;
    let reject!: (cause: unknown) => void;
    const response = new Promise<void>((ok, failed) => {
      resolve = ok;
      reject = failed;
    });
    this.pending.set(request, {
      waiting: new Set(sessions.map(([id]) => id)),
      resolve,
      reject,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!this.events)
        throw new Error('mounted editor has no event transport');
      for (const [sessionId, pageId] of sessions) {
        await this.events.emit('research-note-text-flush', {
          requestId: request,
          sessionId,
          pageId,
        });
      }
      await Promise.race([
        response,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('editor save timed out; preserve input and retry after saving')), 10000);
        }),
      ]);
      return guard;
    } catch (cause) {
      await guard[Symbol.asyncDispose]();
      throw cause;
    } finally {
      if (timer)
        clearTimeout(timer);
    }
  }
  register(sessionId: string, pageId: string | null) {
    if (sessionId === NIL)
      throw new Error('invalid editor identity');
    if (pageId === null) {
      this.sessions.delete(sessionId);
    } else {
      try {
        uuid.decode(encodeJsonValue(pageId));
      } catch {
        throw new Error('invalid note identity');
      }
      this.sessions.set(sessionId, pageId);
    }
  }
  ack(request: string, session: string, error: string | null) {
    const pending = this.pending.get(request);
    if (!pending)
      throw new Error('editor request expired');
    if (!pending.waiting.delete(session)) {
      throw new Error('editor response identity mismatch');
    }
    if (error !== null || pending.waiting.size === 0) {
      this.pending.delete(request);
      if (error !== null) {
        pending.reject(new Error(error));
      } else {
        pending.resolve();
      }
    }
  }
}

export function agentRegisterNoteTextEditor(store: AppStore, sessionId: string, pageId: string | null) {
  store.textEditors().register(sessionId, pageId);
}

export function agentAckNoteTextEditor(store: AppStore, requestId: string, sessionId: string, error: string | null) {
  store.textEditors().ack(requestId, sessionId, error);
}
