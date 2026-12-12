// Original structured omission/lossy-UTF8 reporting; JSON escape amplification is bounded, never silently truncated.
import { RunError } from '@research-assistant/agent-core/runner';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { RetainedOutput, ProcessPoll } from '../process.mts';

function lossy(bytes: Uint8Array) {
  try {
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

export function stream(output: RetainedOutput): JsonValue {
  if (output.omittedBytes === 0n) {
    const bytes = Buffer.concat([output.head, output.tail]);
    return {
      head: bytes.toString('utf8'),
      tail: '',
      omittedBytes: 0n,
      lossyUtf8: lossy(bytes),
    };
  }
  return {
    head: Buffer.from(output.head).toString('utf8'),
    tail: Buffer.from(output.tail).toString('utf8'),
    omittedBytes: output.omittedBytes,
    lossyUtf8: lossy(output.head) || lossy(output.tail),
  };
}

export function render(id: string, poll: ProcessPoll) {
  const value = poll.kind === 'running' ? poll.snapshot : poll.outcome;
  let state = 'running', error = false;
  if (poll.kind === 'finished') {
    const outcome = poll.outcome;
    state = !outcome.drained || outcome.resourceError !== null ? 'recovery_required' : ({
      completed: 'finished',
      cancelled: 'cancelled',
      deadline: 'timed_out',
      ioFailure: 'io_failed',
    } as const)[outcome.reason];
    error = state !== 'finished' || outcome.error !== null || outcome.exit === null || outcome.exit.code !== 0;
  }
  const content = new TextDecoder().decode(encodeCanonicalJsonValue({
    processId: id,
    state,
    cumulative: true,
    exitCode: value.exit?.code === null || value.exit === null ? null : BigInt(value.exit.code),
    signal: value.exit?.signal === null || value.exit === null ? null : BigInt(value.exit.signal),
    stdout: stream(value.stdout),
    stderr: stream(value.stderr),
    terminal: value.terminal === null ? null : stream(value.terminal),
  }));
  if (Buffer.byteLength(content) > 256 * 1024)
    throw new RunError('Budget');
  return { content, is_error: error };
}
