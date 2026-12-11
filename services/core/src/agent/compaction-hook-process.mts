// Original compaction_hook_process.rs, c54f796. Codex compact event/command runner e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import { ModelError } from '@research-assistant/agent-core/model';
import { PipeInput, ProcessError, SupervisedProcess, StopReason, type ProcessSpec, type ProcessLimits, type ProcessOutcome } from './process.mts';

export interface AuthorizedHookCommand {
  readonly process: ProcessSpec;
  readonly transcript_path: string | null;
  readonly launcher: HookProcessLauncher | null;
}
export type HookLaunchFuture = Promise<readonly [SupervisedProcess, PipeInput]>;

export interface HookProcessLauncher {
  launch(request: hooks.CompactionHookRequest, process: ProcessSpec, limits: ProcessLimits, signal?: AbortSignal): HookLaunchFuture;
}

export interface CompactionHookCommandSource {
  prepare(request: hooks.CompactionHookRequest): AuthorizedHookCommand | null;
}

export class HookCommandError extends Error {
  constructor() {
    super('invalid or unavailable compaction hook command');
  }
}

export class ProcessCompactionHooks extends hooks.CompactionHooks {
  constructor(readonly source: CompactionHookCommandSource, readonly timeout: bigint, readonly max_output_bytes: bigint) {
    super();
    if (timeout === 0n || timeout > 24n * 60n * 60n * 1000n || max_output_bytes === 0n || max_output_bytes > 1024n * 1024n) {
      throw new HookCommandError();
    }
  }
  static new(source: CompactionHookCommandSource, timeout: bigint, maxOutputBytes: bigint) {
    return new ProcessCompactionHooks(source, timeout, maxOutputBytes);
  }
  async execute(request: hooks.CompactionHookRequest, signal?: AbortSignal): Promise<hooks.CompactionHookResult> {
    const failed = () => hooks.CompactionHookResult.withoutContext('failed');
    let plan;
    try {
      plan = this.source.prepare(request);
    } catch {
      return failed();
    }
    if (plan === null)
      return hooks.CompactionHookResult.withoutContext('continue');
    let input;
    try {
      input = commandInput(request, plan);
    } catch {
      return failed();
    }
    const limits: ProcessLimits = {
      retainedBytes: Number(this.max_output_bytes * 2n),
      executionTimeout: Number(this.timeout),
      drainTimeout: 1000,
    };
    let process, stdin;
    try {
      [process, stdin] = plan.launcher === null ? SupervisedProcess.spawn(plan.process, limits) : await plan.launcher.launch(request, plan.process, limits, signal);
    } catch {
      return failed();
    }
    let output;
    try {
      output = await runHookProcess(process, stdin, input, false, signal);
    } catch {
      if (signal?.aborted)
        throw new ModelError('Canceled');
      return failed();
    }
    if (signal?.aborted)
      throw new ModelError('Canceled');
    if (output.reason !== StopReason.Completed || !output.drained || output.error !== null || output.resourceError !== null || output.stdout.omittedBytes !== 0n) {
      return failed();
    }
    let stdout;
    try {
      stdout = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat([output.stdout.head, output.stdout.tail]));
    } catch {
      return failed();
    }
    return hooks.CompactionHookResult.fromProcessOutput(request.stage, output.exit?.code ?? null, stdout, this.max_output_bytes);
  }
  notify(_request: hooks.CompactionHookRequest, _notification: hooks.CompactionHookNotification): void { }
  async run(request: hooks.CompactionHookRequest, signal?: AbortSignal) {
    return (await this.execute(request, signal)).outcome;
  }
  override runWithContext(request: hooks.CompactionHookRequest, signal?: AbortSignal) {
    return this.execute(request, signal);
  }
}

export function commandInput(request: hooks.CompactionHookRequest, plan: AuthorizedHookCommand): Uint8Array {
  const event = request.stage === 'preCompact' ? 'PreCompact' : request.stage === 'postCompact' ? 'PostCompact' : 'SessionStart';
  const input: Record<string, JsonValue> = {
    session_id: request.conversation_id,
    turn_id: request.turn_id,
    operation_id: request.operation_id,
    cwd: plan.process.directory,
    transcript_path: plan.transcript_path,
    hook_event_name: event,
    model: request.model.modelId,
  };
  if (request.stage === 'sessionStartCompact') {
    input.source = 'compact';
  } else {
    input.trigger = request.phase === 'manual' ? 'manual' : 'auto';
  }
  let bytes;
  try {
    bytes = encodeCanonicalJsonValue(input);
  } catch {
    throw new HookCommandError();
  }
  if (bytes.length > 64 * 1024)
    throw new HookCommandError();
  return Buffer.concat([bytes, Buffer.from('\n')]);
}
// Original run_hook_process: one owned stdin write, one concurrently retained output drain, cancellation on failed input.
export async function runHookProcess(process: SupervisedProcess, stdin: PipeInput, input: Uint8Array, allowClosedStdin: boolean, signal?: AbortSignal): Promise<ProcessOutcome> {
  let stop!: () => void;
  const stopped = new Promise<void>(resolve => {
    stop = resolve;
  });
  const workspaceOwner = new AbortController();
  const abort = () => {
    stop();
    workspaceOwner.abort();
    stdin.close();
  };
  if (signal?.aborted)
    abort();
  signal?.addEventListener('abort', abort, { once: true });
  const finish = process.finish(stopped);
  const write = (async () => {
    let offset = 0;
    try {
      while (offset < input.length) {
        let count: number;
        try {
          count = await stdin.write(input.subarray(offset), workspaceOwner.signal);
        } catch (cause) {
          if (allowClosedStdin && cause instanceof ProcessError && cause.kind === 'Io' && cause.ioKind === 'BrokenPipe') {
            break;
          }
          throw new HookCommandError();
        }
        if (count === 0)
          throw new HookCommandError();
        offset += count;
      }
    } finally {
      stdin.close();
    }
  })();
  const written = write.then(() => ({ kind: 'written', ok: true } as const), error => ({
    kind: 'written',
    ok: false,
    error,
  } as const));
  const finished = finish.then(output => ({ kind: 'finished', output } as const));
  try {
    const selected = await Promise.race([written, finished]);
    if (selected.kind === 'written') {
      if (!selected.ok)
        stop();
      const output = await finish;
      if (!selected.ok)
        throw new HookCommandError();
      return output;
    }
    workspaceOwner.abort();
    stdin.close();
    await written;
    if (!allowClosedStdin)
      throw new HookCommandError();
    return selected.output;
  } catch {
    stop();
    workspaceOwner.abort();
    stdin.close();
    await Promise.allSettled([write, finish]);
    throw new HookCommandError();
  } finally {
    signal?.removeEventListener('abort', abort);
    stdin.close();
  }
}
