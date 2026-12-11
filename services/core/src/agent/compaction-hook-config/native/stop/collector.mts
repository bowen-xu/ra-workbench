// Original compaction_hook_config/native/stop/collector.rs, c54f796. Callback collection is synchronous and invocation-local.
import type { StopHandlerOutput } from '@research-assistant/agent-core/runner';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { Outcome, type Outcome as AuditOutcome } from '../../../repository/stop-hook-audit.mts';
import type { StopHandlerNotification, StopHandlerObserver } from '../stop.mts';

export type StopCollectedOutcome = {
  readonly kind: 'Completed';
  readonly output: StopHandlerOutput;
} | {
  readonly kind: 'Canceled' | 'NotStarted';
};
export const StopCollectedOutcome = {
  into(value: StopCollectedOutcome): AuditOutcome {
    return value.kind === 'Completed' ? Outcome.from(value.output) : { state: value.kind === 'Canceled' ? 'canceled' : 'not_started' };
  },
};
type State = {
  kind: 'Pending' | 'Started';
} | {
  kind: 'Finished';
  outcome: StopCollectedOutcome;
};

export class StopHandlerCollector implements StopHandlerObserver {
  states: State[] | null;
  private constructor(readonly ids: readonly (readonly [string, string])[]) {
    this.states = ids.map(() => ({ kind: 'Pending' }));
  }
  static new(ids: readonly (readonly [string, string])[]): StopHandlerCollector | null {
    const handlers = new Set<string>(), runs = new Set<string>();
    if (ids.length > 32 || ids.some(([handler, run]) => {
      if (isNilUuid(handler) || isNilUuid(run) || handlers.has(handler) || runs.has(run)) {
        return true;
      }
      handlers.add(handler);
      runs.add(run);
      return false;
    })) {
      return null;
    }
    return new StopHandlerCollector(structuredClone(ids));
  }
  outcomes(canceled: boolean): (readonly [string, string, StopCollectedOutcome])[] | null {
    if (this.states === null)
      return null;
    const result: (readonly [string, string, StopCollectedOutcome])[] = [];
    for (const [index, [handler, run]] of this.ids.entries()) {
      const state = this.states[index];
      if (state?.kind === 'Finished') {
        if (state.outcome.kind === 'Canceled' && !canceled)
          return null;
        result.push([handler, run, structuredClone(state.outcome)]);
      } else if (state?.kind === 'Pending' && canceled) {
        result.push([handler, run, { kind: 'NotStarted' }]);
      } else {
        return null;
      }
    }
    return result;
  }
  notify(handler: string, run: string, event: StopHandlerNotification): void {
    const index = this.ids.findIndex(id => id[0] === handler && id[1] === run);
    if (index === -1) {
      this.states = null;
      return;
    }
    if (this.states === null)
      return;
    const state = this.states[index];
    if (state?.kind === 'Pending' && event.kind === 'Started') {
      this.states[index] = { kind: 'Started' };
    } else if (state?.kind === 'Started' && event.kind === 'Completed') {
      this.states[index] = {
        kind: 'Finished',
        outcome: { kind: 'Completed', output: structuredClone(event.output) },
      };
    } else if (state?.kind === 'Started' && event.kind === 'Canceled') {
      this.states[index] = { kind: 'Finished', outcome: { kind: 'Canceled' } };
    } else {
      this.states = null;
    }
  }
}
