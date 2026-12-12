// Original SessionStart output contract from compaction_hooks/output.rs, c54f796; Codex e363b08c, Apache-2.0.
import { decodeJsonValue, encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { CompactionHookOutcome, CompactionHookStage } from '../compaction-hooks.mts';
import { compactionHookOutcomeFromProcessOutput } from '../compaction-hooks.mts';
import { SessionStartOutputSerde } from './output.wire.mts';
import { rustTrim, utf8Length } from '../../primitives.mts';

export interface CompactionHookResult {
  readonly outcome: CompactionHookOutcome;
  readonly additional_contexts: readonly string[];
}
export type CompactionHookResultFuture = Promise<CompactionHookResult>;

export class HookContextError extends Error {
  constructor() {
    super('hook context preparation unavailable');
    this.name = 'HookContextError';
  }
}
export type HookContextPreparation = Promise<CompactionHookResult>;
export const CompactionHookResult = {
  withoutContext(outcome: CompactionHookOutcome): CompactionHookResult {
    return { outcome, additional_contexts: [] };
  },
  fromProcessOutput(stage: CompactionHookStage, exitCode: number | null, stdout: string, maxOutputBytes: bigint): CompactionHookResult {
    if (utf8Length(stdout) > maxOutputBytes || exitCode !== 0) {
      return this.withoutContext('failed');
    }
    if (stage !== 'sessionStartCompact') {
      return this.withoutContext(compactionHookOutcomeFromProcessOutput(exitCode, stdout));
    }
    const trimmed = rustTrim(stdout);
    if (trimmed === '')
      return this.withoutContext('continue');
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return { outcome: 'continue', additional_contexts: [trimmed] };
    }
    try {
      // Original first decodes serde_json::Value, then the closed typed output.
      const value = decodeJsonValue(new TextEncoder().encode(stdout));
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return this.withoutContext('failed');
      }
      const output = SessionStartOutputSerde.decode(encodeCanonicalJsonValue(value));
      const context = output.hookSpecificOutput?.additionalContext;
      return {
        outcome: output.continue ? 'continue' : 'stop',
        additional_contexts: context == null ? [] : [context],
      };
    } catch {
      return this.withoutContext('failed');
    }
  },
};
