// Original agent-core/src/session.rs at Workbench c54f796: durable journal admission.
import { LiveConversation } from './conversation/live.mts';
import { HistoryQuery, type ConversationStore, type HistoryPage } from './conversation/store.mts';
import type { WriterLease } from './conversation/identity.mts';
import { StoreError } from './conversation/error.mts';
import { ConversationProjection } from './protocol/projection.mts';
import { ProjectionError } from './protocol/projection-types.mts';
import { AgentEvent } from './protocol/event.mts';
import { SessionError } from './session/error.mts';
import { SessionTokenBudgetOwner } from './session/token-budget.mts';

export { SessionError } from './session/error.mts';
export { PreparedTokenBudgetDecision } from './session/token-budget.mts';

export interface CommittedBatch {
  readonly watermark: bigint;
  readonly events: readonly AgentEvent[];
}

function sessionError(error: unknown): never {
  if (error instanceof StoreError)
    throw new SessionError('Storage', error);
  if (error instanceof ProjectionError) {
    throw new SessionError('Projection', error);
  }
  throw error;
}

function canceled(): DOMException {
  return new DOMException('conversation operation canceled', 'AbortError');
}

function awaitOwned<Value>(operation: Promise<Value>, signal: AbortSignal | undefined): Promise<Value> {
  if (signal === undefined)
    return operation;
  return new Promise<Value>((resolve, reject) => {
    const abort = (): void => reject(canceled());
    signal.addEventListener('abort', abort, { once: true });
    operation.then(value => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) {
        abort();
      } else {
        resolve(value);
      }
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    if (signal.aborted)
      abort();
  });
}
/** Same fenced session owns journal and runtime token-window state.
 * Hosts must retain exclusive ownership across async methods and dispose on abandonment.
 */
export class DurableConversation extends SessionTokenBudgetOwner implements Disposable {
  readonly #live: LiveConversation<AgentEvent>;
  #projection: ConversationProjection;
  private constructor(live: LiveConversation<AgentEvent>, projection: ConversationProjection) {
    super();
    this.#live = live;
    this.#projection = projection;
  }
  static async create(store: ConversationStore<AgentEvent>, lease: WriterLease, signal?: AbortSignal): Promise<DurableConversation> {
    let live: LiveConversation<AgentEvent> | undefined;
    try {
      live = await LiveConversation.create(store, lease, signal);
      if (await live.persist(signal) !== 0n)
        throw new StoreError('CorruptHistory');
      return new DurableConversation(live, new ConversationProjection(lease.conversation_id));
    } catch (error) {
      live?.discard();
      return sessionError(error);
    }
  }
  static async resume(store: ConversationStore<AgentEvent>, lease: WriterLease, signal?: AbortSignal): Promise<DurableConversation> {
    let live: LiveConversation<AgentEvent> | undefined;
    try {
      let page: HistoryPage<AgentEvent>;
      [live, page] = await LiveConversation.resume(store, lease, 500, signal);
      const durableCount = page.durable_count;
      const projection = new ConversationProjection(lease.conversation_id);
      for (;;) {
        const previousSeq = projection.seq();
        if (page.durable_count !== durableCount)
          throw new StoreError('CorruptHistory');
        for (const event of page.items) {
          if (projection.apply(event) !== 'applied') {
            throw new StoreError('CorruptHistory');
          }
        }
        const next = page.next_offset;
        if (next === null)
          break;
        if (next !== projection.seq() || next >= durableCount || next <= previousSeq) {
          throw new StoreError('CorruptHistory');
        }
        page = await awaitOwned(store.history(HistoryQuery.new(lease.conversation_id, next, 500), signal), signal);
      }
      if (projection.seq() !== durableCount)
        throw new StoreError('CorruptHistory');
      return new DurableConversation(live, projection);
    } catch (error) {
      live?.discard();
      return sessionError(error);
    }
  }
  protected override contextWriterLease(): WriterLease {
    return this.#live.lease();
  }
  protected override checkContextRequestOwner(turn: string): void {
    if (this.needsRecoveryState)
      throw new SessionError('RecoveryRequired');
    if (this.#projection.activeTurn() !== turn) {
      throw new SessionError('InvalidBatch');
    }
  }
  requestNewContextWindow(turn: string): void {
    this.checkContextWindowReady(turn);
    if (this.tokenBudgetWindow !== null) {
      this.tokenBudgetWindow.requestNewContextWindow();
    } else {
      this.newContextWindowRequested = true;
    }
  }
  takeNewContextWindowRequest(turn: string): boolean {
    this.checkContextWindowReady(turn);
    if (this.tokenBudgetWindow !== null) {
      return this.tokenBudgetWindow.takeNewContextWindowRequest();
    }
    const value = this.newContextWindowRequested;
    this.newContextWindowRequested = false;
    return value;
  }
  clearNewContextWindowRequest(): void {
    this.newContextWindowRequested = false;
    this.tokenBudgetWindow?.clearNewContextWindowRequest();
  }
  projection(): ConversationProjection {
    return this.#projection;
  }
  needsRecovery(): boolean {
    return this.needsRecoveryState;
  }
  async commit(events: readonly AgentEvent[], signal?: AbortSignal): Promise<CommittedBatch> {
    try {
      if (this.needsRecoveryState)
        throw new SessionError('RecoveryRequired');
      if (events.length === 0 || events.length > 500) {
        throw new SessionError('InvalidBatch');
      }
      const candidate = this.#projection.clone();
      const rolledBack = events.some(event => event.payload().type === 'conversationRolledBack');
      for (const event of events) {
        if (candidate.apply(event) !== 'applied') {
          throw new SessionError('InvalidBatch');
        }
      }
      this.needsRecoveryState = true;
      await this.#live.append(events, signal);
      const watermark = await this.#live.flush(signal);
      if (watermark !== candidate.seq())
        throw new StoreError('CorruptHistory');
      this.#projection = candidate;
      this.needsRecoveryState = false;
      if (rolledBack) {
        this.contextWindowNeedsReconcile = true;
        this.clearNewContextWindowRequest();
      }
      return { watermark, events };
    } catch (error) {
      return sessionError(error);
    }
  }
  async interruptRecoveredTurn(requestId: string, timestampMs: bigint): Promise<CommittedBatch | null> {
    if (this.needsRecoveryState)
      throw new SessionError('RecoveryRequired');
    const turnId = this.#projection.activeTurn();
    if (turnId === null)
      return null;
    const outcome = this.#projection.turn(turnId)?.failure != null ? 'failed' : 'interrupted';
    let event: AgentEvent;
    try {
      event = AgentEvent.new(this.#live.lease().conversation_id, this.#projection.seq() + 1n, timestampMs, requestId, {
        type: 'turnFinished',
        turnId,
        outcome,
      });
    } catch {
      throw new SessionError('InvalidBatch');
    }
    return this.commit([event]);
  }
  [Symbol.dispose](): void {
    this.#live.discard();
  }
}
