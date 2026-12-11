// Original execution/compaction_hooks/handlers.rs: bounded invocation-local observer, no SQL callbacks.
import type { CompactionHookRequest, CompactionHookNotification, CompactionHookOutcome, HookHandlerObserver } from '@research-assistant/agent-core/context/compaction-hooks';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';

export class HandlerCollector implements HookHandlerObserver {
  states: {
    started: boolean;
    outcome: CompactionHookOutcome | null;
  }[] | null;
  constructor(readonly request: CompactionHookRequest, readonly ids: readonly string[]) {
    this.states = ids.map(() => ({ started: false, outcome: null }));
  }
  static new(request: CompactionHookRequest, ids: readonly string[]): HandlerCollector | null {
    if (ids.length > 32 || new Set(ids).size !== ids.length || ids.includes('00000000-0000-0000-0000-000000000000')) {
      return null;
    }
    return new HandlerCollector(request, ids);
  }
  completed(aggregate: CompactionHookOutcome): [string, CompactionHookOutcome | null][] | null {
    if (this.states === null)
      return null;
    const out: [string, CompactionHookOutcome | null][] = [];
    for (const [index, id] of this.ids.entries()) {
      const outcome = this.states[index]!.outcome ?? (aggregate === 'canceled' ? 'canceled' : null);
      if (outcome === null)
        return null;
      out.push([id, outcome]);
    }
    return out;
  }
  notify(id: string, request: CompactionHookRequest, event: CompactionHookNotification): void {
    const index = this.ids.indexOf(id);
    if (index === -1 || !ownedValueEqual(request, this.request)) {
      this.states = null;
      return;
    }
    if (this.states === null)
      return;
    const state = this.states[index]!;
    if (event.kind === 'started' && !state.started && state.outcome === null) {
      state.started = true;
    } else if (event.kind === 'completed' && state.started && state.outcome === null) {
      state.outcome = event.outcome;
    } else {
      this.states = null;
    }
  }
}
