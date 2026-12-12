// Original declaration-ordered concurrent hook owner from handlers.rs, c54f796; Codex e363b08c, Apache-2.0.
import { CompactionHooks } from './base.mts';
import type { CompactionHookNotification, CompactionHookOutcome, CompactionHookRequest, CompactionHookStage } from '../compaction-hooks.mts';
import { CompactionHookResult } from './output.mts';
import { isNilUuid } from '../../primitives.mts';

export interface CompactionHookHandler {
  readonly id: string;
  readonly stage: CompactionHookStage;
  readonly hooks: CompactionHooks;
}

export interface HookHandlerObserver {
  notify(handlerId: string, request: CompactionHookRequest, notification: CompactionHookNotification): void;
}

export class InvalidHookHandlers extends Error {
  constructor() {
    super('invalid or duplicate compaction hook handler identity');
    this.name = 'InvalidHookHandlers';
  }
}

class HandlerGuard implements Disposable {
  #completed = false;
  constructor(readonly handler: CompactionHookHandler, readonly observer: HookHandlerObserver, readonly collector: HookHandlerObserver | null, readonly request: CompactionHookRequest) {
    this.#notify({ kind: 'started' });
  }
  #notify(notification: CompactionHookNotification): void {
    this.handler.hooks.notify(this.request, notification);
    this.observer.notify(this.handler.id, this.request, notification);
    this.collector?.notify(this.handler.id, this.request, notification);
  }
  complete(outcome: CompactionHookOutcome): void {
    if (this.#completed)
      return;
    this.#notify({ kind: 'completed', outcome });
    this.#completed = true;
  }
  [Symbol.dispose](): void {
    if (!this.#completed)
      this.complete('canceled');
  }
}

export class ConcurrentCompactionHooks extends CompactionHooks {
  readonly #handlers: readonly CompactionHookHandler[];
  constructor(handlers: readonly CompactionHookHandler[], readonly observer: HookHandlerObserver) {
    super();
    const ids = new Set<string>();
    if (handlers.length > 32 || handlers.some(handler => {
      const duplicate = isNilUuid(handler.id) || ids.has(handler.id);
      ids.add(handler.id);
      return duplicate;
    })) {
      throw new InvalidHookHandlers();
    }
    this.#handlers = [...handlers];
  }
  static new(handlers: readonly CompactionHookHandler[], observer: HookHandlerObserver): ConcurrentCompactionHooks {
    return new ConcurrentCompactionHooks(handlers, observer);
  }
  async #execute(request: CompactionHookRequest, collector: HookHandlerObserver | null, signal?: AbortSignal): Promise<CompactionHookResult> {
    if (signal?.aborted)
      return CompactionHookResult.withoutContext('canceled');
    const selected = this.#handlers.filter(handler => handler.stage === request.stage && handler.hooks.acceptsRequest(request));
    const controller = new AbortController();
    const guards: HandlerGuard[] = [];
    const abort = (): void => {
      controller.abort(signal?.reason);
      for (const guard of guards)
        guard[Symbol.dispose]();
    };
    signal?.addEventListener('abort', abort, { once: true });
    const pending: Promise<CompactionHookResult>[] = [];
    try {
      for (const handler of selected) {
        const owned = structuredClone(request);
        const guard = new HandlerGuard(handler, this.observer, collector, owned);
        guards.push(guard);
        const invoke = async (): Promise<CompactionHookResult> => {
          try {
            const result = await handler.hooks.runWithContext(owned, controller.signal);
            guard.complete(result.outcome);
            return result;
          } finally {
            guard[Symbol.dispose]();
          }
        };
        pending.push(invoke());
      }
      if (signal?.aborted)
        abort();
      // Owned promises are all awaited; completion order cannot reorder configured context.
      const results = await Promise.all(pending);
      let outcome: CompactionHookOutcome = 'continue';
      const contexts: string[] = [];
      if (signal?.aborted)
        return CompactionHookResult.withoutContext('canceled');
      for (const result of results) {
        if (result.outcome === 'canceled') {
          return CompactionHookResult.withoutContext('canceled');
        }
        if (result.outcome === 'stop') {
          outcome = 'stop';
        } else if (result.outcome === 'failed')
          continue;
        if (request.stage === 'sessionStartCompact') {
          contexts.push(...result.additional_contexts);
        }
      }
      return { outcome, additional_contexts: contexts };
    } catch (error) {
      controller.abort(error);
      for (const guard of guards)
        guard[Symbol.dispose]();
      await Promise.allSettled(pending);
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      for (const guard of guards)
        guard[Symbol.dispose]();
    }
  }
  notify(_request: CompactionHookRequest, _notification: CompactionHookNotification): void { }
  async run(request: CompactionHookRequest, signal?: AbortSignal): Promise<CompactionHookOutcome> {
    return (await this.#execute(request, null, signal)).outcome;
  }
  override runWithContext(request: CompactionHookRequest, signal?: AbortSignal): Promise<CompactionHookResult> {
    return this.#execute(request, null, signal);
  }
  override handlerIds(stage: CompactionHookStage): string[] {
    return this.#handlers.filter(handler => handler.stage === stage).map(handler => handler.id);
  }
  override handlerIdsFor(request: CompactionHookRequest): string[] {
    return this.#handlers.filter(handler => handler.stage === request.stage && handler.hooks.acceptsRequest(request)).map(handler => handler.id);
  }
  override validateRequest(request: CompactionHookRequest): void {
    for (const handler of this.#handlers) {
      if (handler.stage === request.stage && handler.hooks.acceptsRequest(request)) {
        handler.hooks.validateRequest(request);
      }
    }
  }
  override runWithHandlerObserver(request: CompactionHookRequest, observer: HookHandlerObserver, signal?: AbortSignal): Promise<CompactionHookResult> {
    return this.#execute(request, observer, signal);
  }
}
