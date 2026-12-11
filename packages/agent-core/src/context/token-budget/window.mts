// Original once/request state from token_budget/window.rs, c54f796; Codex e363b08c, Apache-2.0.
import type { TokenBudgetPolicy, TokenBudgetStatus } from '../token-budget.mts';
import { ModelError } from '../../model/types.mts';
import { isNilUuid, saturatingUsizeAdd } from '../../primitives.mts';

interface State {
  number: bigint;
  firstId: string;
  previousId: string | null;
  id: string;
  requested: boolean;
  reminderDelivered: boolean;
  fallbackDelivered: boolean;
}

export interface TokenBudgetDecision {
  readonly rollover: boolean;
  readonly reminder: string | null;
  readonly fallback: string | null;
}
const TRANSITION_OWNER = Symbol('original token budget transition');

export class TokenBudgetTransition {
  #consumed = false;
  readonly #before: TokenBudgetWindow;
  readonly #after: TokenBudgetWindow;
  readonly #result: TokenBudgetDecision;
  constructor(owner: typeof TRANSITION_OWNER, before: TokenBudgetWindow, after: TokenBudgetWindow, result: TokenBudgetDecision) {
    if (owner !== TRANSITION_OWNER)
      throw new ModelError('InvalidRequest');
    this.#before = before;
    this.#after = after;
    this.#result = result;
  }
  decision(): TokenBudgetDecision {
    return structuredClone(this.#result);
  }
  consume(): readonly [TokenBudgetWindow, TokenBudgetWindow, TokenBudgetDecision] {
    if (this.#consumed)
      throw new ModelError('InvalidRequest');
    this.#consumed = true;
    return [this.#before.clone(), this.#after.clone(), structuredClone(this.#result)];
  }
}

export class TokenBudgetWindow {
  #state: State;
  private constructor(state: State) {
    this.#state = state;
  }
  clone(): TokenBudgetWindow {
    return new TokenBudgetWindow({ ...this.#state });
  }
  equals(other: TokenBudgetWindow): boolean {
    return (Object.keys(this.#state) as (keyof State)[]).every(key => this.#state[key] === other.#state[key]);
  }
  preparePostSampling(policy: TokenBudgetPolicy, status: TokenBudgetStatus, needsFollowUp: boolean): TokenBudgetTransition {
    const after = this.clone();
    const decision = after.postSampling(policy, status, needsFollowUp);
    return new TokenBudgetTransition(TRANSITION_OWNER, this.clone(), after, decision);
  }
  commitPostSampling(transition: TokenBudgetTransition): TokenBudgetDecision {
    const [before, after, decision] = transition.consume();
    if (!this.equals(before))
      throw new ModelError('InvalidRequest');
    this.#state = { ...after.#state };
    return decision;
  }
  static initial(id: string): TokenBudgetWindow {
    return this.restore(0n, id, null, id);
  }
  static restore(number: bigint, first: string, previous: string | null, id: string): TokenBudgetWindow {
    if (isNilUuid(first) || isNilUuid(id) || previous !== null && (isNilUuid(previous) || previous === id)
      || number === 0n && (first !== id || previous !== null) || number > 0n && (first === id || previous === null)) {
      throw new ModelError('InvalidRequest');
    }
    return new TokenBudgetWindow({
      number,
      firstId: first,
      previousId: previous,
      id,
      requested: false,
      reminderDelivered: false,
      fallbackDelivered: false,
    });
  }
  number(): bigint {
    return this.#state.number;
  }
  id(): string {
    return this.#state.id;
  }
  firstId(): string {
    return this.#state.firstId;
  }
  previousId(): string | null {
    return this.#state.previousId;
  }
  requestNewContextWindow(): void {
    this.#state.requested = true;
  }
  takeNewContextWindowRequest(): boolean {
    const requested = this.#state.requested;
    this.#state.requested = false;
    return requested;
  }
  clearNewContextWindowRequest(): void {
    this.#state.requested = false;
  }
  advance(next: string): void {
    const state = this.#state;
    if (isNilUuid(next) || next === state.id || next === state.firstId || next === state.previousId) {
      throw new ModelError('InvalidRequest');
    }
    this.#state = {
      ...state,
      number: saturatingUsizeAdd(state.number, 1n),
      previousId: state.id,
      id: next,
      requested: false,
      reminderDelivered: false,
      fallbackDelivered: false,
    };
  }
  postSampling(policy: TokenBudgetPolicy, status: TokenBudgetStatus, needsFollowUp: boolean): TokenBudgetDecision {
    const rollover = needsFollowUp && (this.takeNewContextWindowRequest() || status.token_limit_reached);
    const remaining = status.base_window_tokens_remaining;
    if (remaining === null)
      return {
        rollover,
        reminder: null,
        fallback: null,
      };
    let reminder: string | null = null;
    let fallback: string | null = null;
    const settings = policy.settings();
    if (!this.#state.reminderDelivered && settings.reminder_threshold_tokens !== null && remaining <= settings.reminder_threshold_tokens) {
      this.#state.reminderDelivered = true;
      reminder = settings.reminder_message_template.replaceAll('{n_remaining}', remaining.toString());
    }
    if (!rollover && !status.token_limit_reached && remaining === 0n && !this.#state.fallbackDelivered && settings.auto_compact_fallback_prompt !== null) {
      this.#state.fallbackDelivered = true;
      fallback = settings.auto_compact_fallback_prompt;
    }
    return {
      rollover,
      reminder,
      fallback,
    };
  }
}
