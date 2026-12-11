// Original session/token_budget.rs, Workbench c54f796.
// Window ownership adapted from Codex state/auto_compact_window.rs e363b08c,
// Copyright 2025 OpenAI, Apache-2.0; see third-party/codex/{LICENSE,NOTICE}.
import type { WriterLease } from '../conversation/identity.mts';
import { TokenBudgetWindow, type TokenBudgetTransition, type TokenBudgetDecision } from '../context/token-budget/window.mts';
import type { TokenBudgetPolicy, TokenBudgetStatus } from '../context/token-budget.mts';
import { SessionError } from './error.mts';

const PREPARED = Symbol('session token-budget prepared owner');

interface PreparedState {
  readonly lease: WriterLease;
  readonly turn: string;
  readonly transition: TokenBudgetTransition;
}

export class PreparedTokenBudgetDecision {
  readonly #value: PreparedState;
  #consumed = false;
  constructor(token: typeof PREPARED, lease: WriterLease, turn: string, transition: TokenBudgetTransition) {
    if (token !== PREPARED)
      throw new SessionError('InvalidBatch');
    this.#value = {
      lease: structuredClone(lease),
      turn,
      transition,
    };
  }
  decision(): TokenBudgetDecision {
    return this.#value.transition.decision();
  }
  consume(token: typeof PREPARED): PreparedState {
    if (token !== PREPARED || this.#consumed) {
      throw new SessionError('InvalidBatch');
    }
    this.#consumed = true;
    return this.#value;
  }
}

function sameLease(left: WriterLease, right: WriterLease): boolean {
  return left.conversation_id === right.conversation_id && left.writer_id === right.writer_id;
}

function ownedPersistence(operation: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined)
    return operation;
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(new DOMException('session persistence canceled', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    operation.then(() => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) {
        abort();
      } else {
        resolve();
      }
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    if (signal.aborted)
      abort();
  });
}
/** Source-relative half of the same session object, not an independent window owner.
 * Original &mut self requires the host to retain its owner lock across awaited writes.
 */
export abstract class SessionTokenBudgetOwner {
  protected needsRecoveryState = false;
  protected newContextWindowRequested = false;
  protected tokenBudgetWindow: TokenBudgetWindow | null = null;
  protected contextWindowNeedsReconcile = false;
  protected abstract contextWriterLease(): WriterLease;
  protected abstract checkContextRequestOwner(turn: string): void;
  protected checkContextWindowReady(turn: string): void {
    this.checkContextRequestOwner(turn);
    if (this.contextWindowNeedsReconcile && this.tokenBudgetWindow !== null) {
      throw new SessionError('InvalidBatch');
    }
  }
  hasTokenBudgetWindow(): boolean {
    return this.tokenBudgetWindow !== null;
  }
  restoreTokenBudgetWindow(turn: string, number: bigint, first: string, previous: string | null, current: string): void {
    this.checkContextRequestOwner(turn);
    const existing = this.tokenBudgetWindow;
    if (existing !== null) {
      if (existing.number() === number && existing.firstId() === first && existing.previousId() === previous && existing.id() === current) {
        this.contextWindowNeedsReconcile = false;
        return;
      }
      if (!this.contextWindowNeedsReconcile)
        throw new SessionError('InvalidBatch');
    }
    let window: TokenBudgetWindow;
    try {
      window = TokenBudgetWindow.restore(number, first, previous, current);
    } catch {
      throw new SessionError('InvalidBatch');
    }
    const requested = this.newContextWindowRequested;
    this.newContextWindowRequested = false;
    if (requested)
      window.requestNewContextWindow();
    this.tokenBudgetWindow = window;
    this.contextWindowNeedsReconcile = false;
  }
  advanceTokenBudgetWindow(turn: string, expected: string, next: string): void {
    this.checkContextWindowReady(turn);
    const window = this.tokenBudgetWindow;
    if (window === null || window.id() !== expected) {
      throw new SessionError('InvalidBatch');
    }
    try {
      window.advance(next);
    } catch {
      throw new SessionError('InvalidBatch');
    }
  }
  postSamplingTokenBudget(turn: string, expected: string, policy: TokenBudgetPolicy, status: TokenBudgetStatus, needsFollowUp: boolean): TokenBudgetDecision {
    return this.commitPostSamplingTokenBudget(turn, this.preparePostSamplingTokenBudget(turn, expected, policy, status, needsFollowUp));
  }
  preparePostSamplingTokenBudget(turn: string, expected: string, policy: TokenBudgetPolicy, status: TokenBudgetStatus, needsFollowUp: boolean): PreparedTokenBudgetDecision {
    this.checkContextWindowReady(turn);
    const window = this.tokenBudgetWindow;
    if (window === null || window.id() !== expected) {
      throw new SessionError('InvalidBatch');
    }
    return new PreparedTokenBudgetDecision(PREPARED, this.contextWriterLease(), turn, window.preparePostSampling(policy, status, needsFollowUp));
  }
  commitPostSamplingTokenBudget(turn: string, prepared: PreparedTokenBudgetDecision): TokenBudgetDecision {
    const value = prepared.consume(PREPARED);
    this.checkContextWindowReady(turn);
    if (value.turn !== turn || !sameLease(value.lease, this.contextWriterLease()) || this.tokenBudgetWindow === null) {
      throw new SessionError('InvalidBatch');
    }
    try {
      return this.tokenBudgetWindow.commitPostSampling(value.transition);
    } catch {
      throw new SessionError('InvalidBatch');
    }
  }
  /** Callback preserves the original lazy Future: no write starts before validation. */
  async persistPostSamplingTokenBudget(turn: string, prepared: PreparedTokenBudgetDecision, persist: (signal?: AbortSignal) => Promise<void>, signal?: AbortSignal): Promise<TokenBudgetDecision> {
    const value = prepared.consume(PREPARED);
    this.checkContextWindowReady(turn);
    if (value.turn !== turn || !sameLease(value.lease, this.contextWriterLease()) || this.tokenBudgetWindow === null) {
      throw new SessionError('InvalidBatch');
    }
    const candidate = this.tokenBudgetWindow.clone();
    let decision: TokenBudgetDecision;
    try {
      decision = candidate.commitPostSampling(value.transition);
    } catch {
      throw new SessionError('InvalidBatch');
    }
    this.needsRecoveryState = true;
    // A canceled/failed acknowledgement never installs candidate claims or un-fences this owner.
    if (signal?.aborted) {
      throw new DOMException('session persistence canceled', 'AbortError');
    }
    await ownedPersistence(persist(signal), signal);
    this.tokenBudgetWindow = candidate;
    this.needsRecoveryState = false;
    return decision;
  }
}
