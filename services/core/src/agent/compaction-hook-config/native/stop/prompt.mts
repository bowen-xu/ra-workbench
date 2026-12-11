// Original stop/prompt.rs, c54f796; Codex protocol/items e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { XMLBuilder } from 'fast-xml-parser';
import { aggregateStopOutputs, type StopHandlerOutput } from '@research-assistant/agent-core/runner';
import { readShape } from '@research-assistant/workbench-backend-sdk/serde';
import type { Outcome, Recorded } from '../../../repository/stop-hook-audit.mts';

export interface StopPromptPart {
  readonly run_id: string;
  readonly input_text: string;
}
export type StopResolution = {
  readonly kind: 'Canceled' | 'Continue';
} | {
  readonly kind: 'Stop';
  readonly reason: string | null;
} | {
  readonly kind: 'FollowUp';
  readonly parts: readonly StopPromptPart[];
};
export const StopResolution = {
  fromRecorded(record: Recorded): StopResolution | null {
    return record.finished === null ? null : resolution(record.finished.canceled, record.finished.outcomes);
  },
};

export function resolution(canceled: boolean, outcomes: readonly (readonly [string, string, Outcome])[]): StopResolution {
  if (canceled)
    return { kind: 'Canceled' };
  const completed: ([string, StopHandlerOutput])[] = [];
  for (const [, run, outcome] of outcomes) {
    if (outcome.state === 'completed') {
      completed.push([run, { status: structuredClone(outcome.status), system_message: outcome.system_message }]);
    }
  }
  const aggregate = aggregateStopOutputs(completed);
  if (aggregate.stopped)
    return { kind: 'Stop', reason: aggregate.stop_reason };
  const parts: StopPromptPart[] = [];
  for (const fragment of aggregate.fragments) {
    try {
      const run_id = readShape({ kind: 'uuid' }, fragment.hook_run_id) as string;
      const input_text = new XMLBuilder({
        ignoreAttributes: false,
        attributeNamePrefix: '@_',
        textNodeName: '#text',
        format: false,
        suppressEmptyNode: false,
        processEntities: true,
      }).build({ hook_prompt: { '@_hook_run_id': fragment.hook_run_id, '#text': fragment.text } });
      parts.push({ run_id, input_text });
    } catch {
      continue;
    }
  }
  return parts.length === 0 ? { kind: 'Continue' } : { kind: 'FollowUp', parts };
}
