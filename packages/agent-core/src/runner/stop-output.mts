// Original stop_output.rs, c54f796; Codex hooks/stop/output schema e363b08c, Apache-2.0.
import { decodeJsonValue, encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { OutputWireSerde } from './stop-output.wire.mts';
import { rustTrim } from '../primitives.mts';

export type StopEvent = 'stop' | 'subagentStop';
export type StopHandlerStatus = {
  readonly kind: 'completed';
} | {
  readonly kind: 'failed';
  readonly diagnostic: string;
} | {
  readonly kind: 'stopped';
  readonly reason: string | null;
} | {
  readonly kind: 'blocked';
  readonly feedback: string;
};

export interface StopHandlerOutput {
  readonly status: StopHandlerStatus;
  readonly system_message: string | null;
}

export function stopHandlerOutputFromProcessOutput(event: StopEvent, exitCode: number | null, stdout: string, stderr: string): StopHandlerOutput {
  const name = event === 'stop' ? 'Stop' : 'SubagentStop';
  const fail = (diagnostic: string): StopHandlerOutput => ({ status: { kind: 'failed', diagnostic }, system_message: null });
  if (exitCode === 0) {
    if (rustTrim(stdout) === '') {
      return { status: { kind: 'completed' }, system_message: null };
    }
    let parsed: ReturnType<typeof OutputWireSerde.decode>;
    try {
      const value = decodeJsonValue(new TextEncoder().encode(rustTrim(stdout)));
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return fail(event === 'stop'
          ? 'hook returned invalid stop hook JSON output' : 'hook returned invalid subagent stop hook JSON output');
      }
      parsed = OutputWireSerde.decode(encodeCanonicalJsonValue(value));
    } catch {
      return fail(event === 'stop' ? 'hook returned invalid stop hook JSON output' : 'hook returned invalid subagent stop hook JSON output');
    }
    const universal = parsed.universal;
    let status: StopHandlerStatus;
    if (!universal.continue) {
      status = { kind: 'stopped', reason: universal.stopReason };
    } else if (parsed.decision !== null) {
      const reason = parsed.reason === null ? '' : rustTrim(parsed.reason);
      status = reason !== '' ? { kind: 'blocked', feedback: reason } : {
        kind: 'failed',
        diagnostic: `${name} hook returned decision:block without a non-empty reason`,
      };
    } else {
      status = { kind: 'completed' };
    }
    return { status, system_message: universal.systemMessage };
  }
  if (exitCode === 2) {
    const feedback = rustTrim(stderr);
    return feedback === '' ? fail(`${name} hook exited with code 2 but did not write a continuation prompt to stderr`)
      : { status: { kind: 'blocked', feedback }, system_message: null };
  }
  return fail(exitCode === null ? 'hook exited without a status code' : `hook exited with code ${exitCode}`);
}
export const StopHandlerOutput = { fromProcessOutput: stopHandlerOutputFromProcessOutput };

export interface StopPromptFragment {
  readonly hook_run_id: string;
  readonly text: string;
}

export interface StopOutputAggregate {
  readonly stopped: boolean;
  readonly stop_reason: string | null;
  readonly fragments: readonly StopPromptFragment[];
}

export function aggregateStopOutputs(input: Iterable<readonly [string, StopHandlerOutput]>): StopOutputAggregate {
  const results = [...input];
  const stopped = results.some(([, output]) => output.status.kind === 'stopped');
  let stopReason: string | null = null;
  for (const [, output] of results) {
    if (output.status.kind === 'stopped' && output.status.reason !== null) {
      stopReason = output.status.reason;
      break;
    }
  }
  const fragments = stopped ? [] : results.flatMap(([id, output]) => output.status.kind === 'blocked' ? [{ hook_run_id: id, text: output.status.feedback }] : []);
  return {
    stopped,
    stop_reason: stopReason,
    fragments,
  };
}
