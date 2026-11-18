// Original compaction_hooks.rs, c54f796; Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {CompactionPhase} from './compaction-strategy.mts';
import type {ModelIdentity} from '../protocol/index.mts';
import {rustTrim} from '../primitives.mts';
import {CompactionHookResult} from './compaction-hooks/output.mts';
import type {HookHandlerObserver} from './compaction-hooks/handlers.mts';
export {ConcurrentCompactionHooks, InvalidHookHandlers} from './compaction-hooks/handlers.mts';
export type {CompactionHookHandler, HookHandlerObserver} from './compaction-hooks/handlers.mts';
export {CompactionHookResult, HookContextError} from './compaction-hooks/output.mts';
export const withoutContext = CompactionHookResult.withoutContext;
export type {CompactionHookResultFuture, HookContextPreparation} from './compaction-hooks/output.mts';
export type CompactionHookStage = 'preCompact' | 'postCompact' | 'sessionStartCompact';
export interface CompactionHookRequest {
  readonly operation_id: string; readonly conversation_id: string; readonly turn_id: string;
  readonly phase: CompactionPhase; readonly model: ModelIdentity; readonly stage: CompactionHookStage;
}
export type CompactionHookOutcome = 'continue' | 'stop' | 'failed' | 'canceled';
const outcomeWire = defineSerde<{readonly continue: boolean | null}>({kind: 'struct', denyUnknown: false,
  fields: {continue: {shape: {kind: 'option', item: {kind: 'bool'}}}}});
export function compactionHookOutcomeFromProcessOutput(exitCode: number | null, stdout: string): CompactionHookOutcome {
  if (exitCode !== 0) return 'failed'; if (rustTrim(stdout) === '') return 'continue';
  try {return outcomeWire.decode(new TextEncoder().encode(stdout)).continue === false ? 'stop' : 'continue';}
  catch {return /^[\p{White_Space}]*[\{\[]/u.test(stdout) ? 'failed' : 'continue';}
}
export const CompactionHookOutcome = {fromProcessOutput: compactionHookOutcomeFromProcessOutput};
export type CompactionHookNotification = {readonly kind: 'started'} | {readonly kind: 'completed'; readonly outcome: CompactionHookOutcome};
export type CompactionHookFuture = Promise<CompactionHookOutcome>;
/** Optional AbortSignal expresses the original task-owned Future drop; adapters own teardown. */
export abstract class CompactionHooks {
  abstract notify(request: CompactionHookRequest, notification: CompactionHookNotification): void;
  abstract run(request: CompactionHookRequest, signal?: AbortSignal): Promise<CompactionHookOutcome>;
  async runWithContext(request: CompactionHookRequest, signal?: AbortSignal): Promise<CompactionHookResult> {return CompactionHookResult.withoutContext(await this.run(request, signal));}
  handlerIds(_stage: CompactionHookStage): string[] {return [];}
  acceptsRequest(_request: CompactionHookRequest): boolean {return true;}
  handlerIdsFor(request: CompactionHookRequest): string[] {return this.handlerIds(request.stage);}
  validateRequest(_request: CompactionHookRequest): void {}
  runWithHandlerObserver(request: CompactionHookRequest, _observer: HookHandlerObserver, signal?: AbortSignal): Promise<CompactionHookResult> {return this.runWithContext(request, signal);}
  async prepareContext(_request: CompactionHookRequest, result: CompactionHookResult): Promise<CompactionHookResult> {return result;}
}
