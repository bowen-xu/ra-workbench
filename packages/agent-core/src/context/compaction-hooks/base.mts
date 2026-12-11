// Unique original CompactionHooks owner; compaction_hooks.rs at Workbench c54f796.
import type { CompactionHookRequest, CompactionHookNotification, CompactionHookStage, CompactionHookOutcome } from '../compaction-hooks.mts';
import { CompactionHookResult } from './output.mts';
import type { HookHandlerObserver } from './handlers.mts';

export abstract class CompactionHooks {
  abstract notify(request: CompactionHookRequest, notification: CompactionHookNotification): void;
  abstract run(request: CompactionHookRequest, signal?: AbortSignal): Promise<CompactionHookOutcome>;
  async runWithContext(request: CompactionHookRequest, signal?: AbortSignal): Promise<CompactionHookResult> {
    return CompactionHookResult.withoutContext(await this.run(request, signal));
  }
  handlerIds(_stage: CompactionHookStage): string[] {
    return [];
  }
  acceptsRequest(_request: CompactionHookRequest): boolean {
    return true;
  }
  handlerIdsFor(request: CompactionHookRequest): string[] {
    return this.handlerIds(request.stage);
  }
  validateRequest(_request: CompactionHookRequest): void { }
  runWithHandlerObserver(request: CompactionHookRequest, _observer: HookHandlerObserver, signal?: AbortSignal): Promise<CompactionHookResult> {
    return this.runWithContext(request, signal);
  }
  async prepareContext(_request: CompactionHookRequest, result: CompactionHookResult): Promise<CompactionHookResult> {
    return result;
  }
}
