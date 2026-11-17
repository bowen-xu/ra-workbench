// Original compaction_hooks/{handlers,output}/tests.rs fixture, c54f796.
import type {CompactionHookRequest, CompactionHookStage, CompactionHookNotification, HookHandlerObserver} from '../../src/context/compaction-hooks.mts';
export const uuid = (value: number): string => `00000000-0000-0000-0000-${value.toString(16).padStart(12, '0')}`;
export const hookRequest = (stage: CompactionHookStage): CompactionHookRequest => ({operation_id: uuid(1), conversation_id: uuid(2), turn_id: uuid(3), phase: 'manual', stage,
  model: {providerId: 'test', modelId: 'model', revision: null}});
export class Observer implements HookHandlerObserver {
  readonly events: [string, CompactionHookNotification][] = [];
  notify(id: string, _request: CompactionHookRequest, notification: CompactionHookNotification): void {this.events.push([id, structuredClone(notification)]);}
}
export class Barrier {
  #count = 0; readonly #ready = Promise.withResolvers<void>();
  constructor(readonly parties: number) {}
  wait(): Promise<void> {this.#count++; if (this.#count >= this.parties) this.#ready.resolve(); return this.#ready.promise;}
}
export function ownedWait<Value>(promise: Promise<Value>, signal?: AbortSignal): Promise<Value> {
  if (signal === undefined) return promise;
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(new DOMException('test-owned wait canceled', 'AbortError'));
    signal.addEventListener('abort', abort, {once: true});
    promise.then(value => {signal.removeEventListener('abort', abort); if (signal.aborted) abort(); else resolve(value);}, error => {signal.removeEventListener('abort', abort); reject(error);});
    if (signal.aborted) abort();
  });
}
export class Notify {
  #permit = false; #waiter: ReturnType<typeof Promise.withResolvers<void>> | null = null;
  notifyOne(): void {if (this.#waiter !== null) {this.#waiter.resolve(); this.#waiter = null;} else this.#permit = true;}
  notified(signal?: AbortSignal): Promise<void> {
    if (this.#permit) {this.#permit = false; return Promise.resolve();}
    this.#waiter = Promise.withResolvers<void>(); return ownedWait(this.#waiter.promise, signal);
  }
}
