// Original stop_hook_process.rs, c54f796. Codex Stop input protocol e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ModelError } from '@research-assistant/agent-core/model';
import { StopHandlerOutput, type StopHandlerOutput as StopOutput } from '@research-assistant/agent-core/runner';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { HookCommandError, runHookProcess, type HookLaunchFuture } from './compaction-hook-process.mts';
import { StopReason, type ProcessSpec, type ProcessLimits, type RetainedOutput } from './process.mts';

export type StopTarget = {
  readonly kind: 'stop';
} | {
  readonly kind: 'subagentStop';
  readonly agent_id: string;
  readonly agent_type: string;
  readonly agent_transcript_path: string | Uint8Array | null;
};
export const StopTarget = {
  Stop: { kind: 'stop' } as StopTarget,
  SubagentStop(agent_id: string, agent_type: string, agent_transcript_path: string | Uint8Array | null): StopTarget {
    return {
      kind: 'subagentStop',
      agent_id,
      agent_type,
      agent_transcript_path,
    };
  },
};

export interface StopRequest {
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly model: ModelIdentity;
  readonly permission_mode: string;
  readonly stop_hook_active: boolean;
  readonly last_assistant_message: string | null;
  readonly target: StopTarget;
}

export interface StopHookLauncher {
  launch(request: StopRequest, process: ProcessSpec, limits: ProcessLimits, signal?: AbortSignal): HookLaunchFuture;
}

export interface AuthorizedStopCommand {
  readonly process: ProcessSpec;
  readonly transcript_path: string | Uint8Array | null;
  readonly launcher: StopHookLauncher;
}

export interface StopCommandSource {
  prepare(request: StopRequest): AuthorizedStopCommand | null;
}

export class ProcessStopHook {
  constructor(readonly source: StopCommandSource, readonly timeout: bigint, readonly max_output_bytes: bigint) {
    if (timeout === 0n || timeout > 24n * 60n * 60n * 1000n || max_output_bytes === 0n || max_output_bytes > 1024n * 1024n) {
      throw new HookCommandError();
    }
  }
  static new(source: StopCommandSource, timeout: bigint, maxOutputBytes: bigint) {
    return new ProcessStopHook(source, timeout, maxOutputBytes);
  }
  async run(request: StopRequest, signal?: AbortSignal): Promise<StopOutput> {
    let plan;
    try {
      plan = this.source.prepare(request);
    } catch {
      return failed('hook command authorization failed');
    }
    if (plan === null)
      return { status: { kind: 'completed' }, system_message: null };
    let input;
    try {
      input = commandInput(request, plan);
    } catch {
      return failed('hook input serialization failed');
    }
    const limits: ProcessLimits = {
      retainedBytes: Number(this.max_output_bytes * 2n),
      executionTimeout: Number(this.timeout),
      drainTimeout: 1000,
    };
    let process, stdin;
    try {
      [process, stdin] = await plan.launcher.launch(request, plan.process, limits, signal);
    } catch {
      return failed('hook process launch failed');
    }
    let output;
    try {
      output = await runHookProcess(process, stdin, input, true, signal);
    } catch {
      if (signal?.aborted)
        throw new ModelError('Canceled');
      return failed('hook process input failed');
    }
    if (signal?.aborted)
      throw new ModelError('Canceled');
    if (output.reason !== StopReason.Completed || !output.drained || output.error !== null || output.resourceError !== null) {
      return failed('hook process did not complete safely');
    }
    const code = output.exit?.code ?? null;
    let stdout = '', stderr = '';
    if (code === 0) {
      const text = completeText(output.stdout);
      if (text === null)
        return failed('hook stdout is incomplete');
      stdout = text;
    } else if (code === 2) {
      const text = completeText(output.stderr);
      if (text === null)
        return failed('hook stderr is incomplete');
      stderr = text;
    }
    return StopHandlerOutput.fromProcessOutput(request.target.kind === 'stop' ? 'stop' : 'subagentStop', code, stdout, stderr);
  }
}

export function completeText(output: RetainedOutput): string | null {
  return output.omittedBytes === 0n ? Buffer.concat([output.head, output.tail]).toString('utf8') : null;
}
export const failed = (diagnostic: string): StopOutput => ({ status: { kind: 'failed', diagnostic }, system_message: null });

function displayPath(value: string | Uint8Array | null): string | null {
  return value === null || typeof value === 'string' ? value : Buffer.from(value).toString('utf8');
}

export function commandInput(request: StopRequest, plan: AuthorizedStopCommand): Uint8Array {
  const input: Record<string, JsonValue> = {
    session_id: request.conversation_id,
    turn_id: request.turn_id,
    transcript_path: displayPath(plan.transcript_path),
    cwd: plan.process.directory,
    hook_event_name: request.target.kind === 'stop' ? 'Stop' : 'SubagentStop',
    model: request.model.modelId,
    permission_mode: request.permission_mode,
    stop_hook_active: request.stop_hook_active,
    last_assistant_message: request.last_assistant_message,
  };
  if (request.target.kind === 'subagentStop') {
    input.agent_id = request.target.agent_id;
    input.agent_type = request.target.agent_type;
    input.agent_transcript_path = displayPath(request.target.agent_transcript_path);
  }
  try {
    return Buffer.concat([encodeCanonicalJsonValue(input), Buffer.from('\n')]);
  } catch {
    throw new HookCommandError();
  }
}
