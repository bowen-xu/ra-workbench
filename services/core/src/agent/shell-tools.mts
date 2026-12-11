// Original shell orchestration: request admission, exact partial progress and result ACK own process forget.
import { ToolExecutor, RunError, ToolOutcomeDiagnostic, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ShellHost } from './shell-tools/host.mts';
import type { ToolCall } from '@research-assistant/agent-core/model';
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ProcessRegistry, ProcessRegistryError } from './process.mts';
import { definitions } from './shell-tools/definitions.mts';
import { render } from './shell-tools/output.mts';
import { decodeObject } from './tool-arguments.mts';

export * as workspace_host from './shell-tools/workspace-host.mts';
export const EXEC = 'research_exec_command', PROCESS = 'research_process';

export interface ExecRequest {
  command: string;
  terminal: boolean;
  yield_ms: bigint;
}
export type ProcessRequest = {
  action: 'poll';
  process_id: string;
  yield_ms: bigint;
} | {
  action: 'write';
  process_id: string;
  text: string;
} | {
  action: 'close_input' | 'cancel';
  process_id: string;
};
export type ShellRequest = {
  kind: 'exec';
  request: ExecRequest;
} | {
  kind: 'process';
  request: ProcessRequest;
};
export const ExecRequestSerde = defineSerde<ExecRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    command: { shape: { kind: 'string' } },
    terminal: { shape: { kind: 'bool' }, default: false },
    yield_ms: { shape: { kind: 'u64' }, default: 0n },
  },
});
export const ProcessRequestSerde = defineSerde<ProcessRequest>({
  kind: 'enum',
  tag: 'action',
  denyUnknown: true,
  variants: [
    {
      name: 'poll',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { process_id: { shape: { kind: 'uuid' } }, yield_ms: { shape: { kind: 'u64' } } },
      },
    },
    {
      name: 'write',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { process_id: { shape: { kind: 'uuid' } }, text: { shape: { kind: 'string' } } },
      },
    },
    {
      name: 'close_input',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { process_id: { shape: { kind: 'uuid' } } },
      },
    },
    {
      name: 'cancel',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { process_id: { shape: { kind: 'uuid' } } },
      },
    },
  ],
});
export { ShellHost } from './shell-tools/host.mts';

interface Receipt {
  call: ToolCall;
  scope: WorkspaceIdentity;
  forget: string | null;
  delivered: boolean;
  acknowledged: boolean;
}
const NIL = '00000000-0000-0000-0000-000000000000';
const equalJson = (a: JsonValue, b: JsonValue) => Buffer.from(encodeCanonicalJsonValue(a)).equals(Buffer.from(encodeCanonicalJsonValue(b)));

export class ShellTools extends ToolExecutor {
  private readonly calls = new Map<string, Receipt>();
  constructor(readonly registry: ProcessRegistry, readonly scopeIdentity: WorkspaceIdentity, readonly host: ShellHost) {
    super();
  }
  definitions() {
    return definitions();
  }
  private receiptError(call: ToolCall, scope: WorkspaceIdentity, process: string | null, cause: string) {
    const detail: Record<string, JsonValue> = {
      code: 'SHELL_RESULT_ACK_UNCONFIRMED',
      phase: 'result-ack',
      safeCause: cause,
      conversationId: scope.conversation_id,
      turnId: scope.turn_id,
      leaseId: scope.lease_id,
    };
    if (call.callId !== '' && Buffer.byteLength(call.callId) <= 1024 && /^[A-Za-z0-9_\-.:/]*$/u.test(call.callId)) {
      detail.callId = call.callId;
    }
    if (process !== null)
      detail.resultId = process;
    try {
      return new RunError('EventSinkDiagnostic', ToolOutcomeDiagnostic.tryFromValue(detail));
    } catch {
      return new RunError('EventSink');
    }
  }
  static parse(call: ToolCall): ShellRequest {
    if (call.callId === '' || Buffer.byteLength(call.callId) > 512) {
      throw new RunError('ToolRejected');
    }
    const hint = 'Provide the fields for this shell operation with the types declared in its tool parameters.';
    let request: ShellRequest;
    if (call.name === EXEC) {
      request = { kind: 'exec', request: decodeObject(call.arguments, hint, ExecRequestSerde) };
    } else if (call.name === PROCESS) {
      request = { kind: 'process', request: decodeObject(call.arguments, hint, ProcessRequestSerde) };
    } else {
      throw new RunError('ToolRejected');
    }
    let valid: boolean;
    if (request.kind === 'exec') {
      const args = request.request;
      valid = args.command !== '' && Buffer.byteLength(args.command) <= 64 * 1024 && !args.command.includes('\0') && args.yield_ms <= 60000n;
    } else {
      const args = request.request;
      valid = args.process_id !== NIL && (args.action === 'poll' ? args.yield_ms <= 60000n : args.action === 'write' ? Buffer.byteLength(args.text) <= 64 * 1024 : true);
    }
    if (!valid) {
      throw new RunError('ToolArguments', 'Shell arguments exceed the declared command, process identity or yield limits.');
    }
    return request;
  }
  private async poll(scope: WorkspaceIdentity, id: string, yieldMs: bigint): Promise<readonly [ToolOutput, string | null]> {
    let poll;
    try {
      poll = await this.registry.poll(scope, id, Number(yieldMs));
    } catch {
      throw new RunError('EventSink');
    }
    return [render(id, poll), poll.kind === 'finished' && poll.outcome.drained && poll.outcome.resourceError === null ? id : null];
  }
  validate(call: ToolCall) {
    ShellTools.parse(call);
  }
  async authorizeAndExecute(call: ToolCall) {
    const request = ShellTools.parse(call);
    if (this.calls.has(call.callId) || this.calls.size >= 4096) {
      throw new RunError('ToolRejected');
    }
    const scope = await this.host.scope(structuredClone(this.scopeIdentity));
    if (scope.conversation_id !== this.scopeIdentity.conversation_id || scope.turn_id !== this.scopeIdentity.turn_id || scope.environment_id !== this.scopeIdentity.environment_id || scope.lease_id === NIL) {
      throw new RunError('ToolRejected');
    }
    await this.host.authorize(structuredClone(scope), structuredClone(request));
    if (this.calls.has(call.callId) || this.calls.size >= 4096) {
      throw new RunError('ToolRejected');
    }
    this.calls.set(call.callId, {
      call: structuredClone(call),
      scope: structuredClone(scope),
      forget: null,
      delivered: false,
      acknowledged: false,
    });
    let result: ToolOutput;
    let forget: string | null = null;
    if (request.kind === 'exec') {
      const id = await this.host.launch(this.registry, scope, request.request);
      [result, forget] = await this.poll(scope, id, request.request.yield_ms);
    } else {
      const args = request.request;
      if (args.action === 'poll') {
        [result, forget] = await this.poll(scope, args.process_id, args.yield_ms);
      } else if (args.action === 'write') {
        let written: number;
        try {
          written = await this.registry.write(scope, args.process_id, Buffer.from(args.text));
        } catch {
          throw new RunError('EventSink');
        }
        result = {
          content: new TextDecoder().decode(encodeCanonicalJsonValue({
            processId: args.process_id,
            writtenBytes: BigInt(written),
            requestedBytes: BigInt(Buffer.byteLength(args.text)),
          })),
          is_error: false,
        };
      } else if (args.action === 'close_input') {
        try {
          await this.registry.closeInput(scope, args.process_id);
        } catch {
          throw new RunError('EventSink');
        }
        result = {
          content: 'Input handle closed; for a terminal this does not send EOF.',
          is_error: false,
        };
      } else {
        try {
          this.registry.cancel(scope, args.process_id);
        } catch {
          throw new RunError('EventSink');
        }
        result = {
          content: 'Cancellation requested; poll to confirm exit and collect final output.',
          is_error: false,
        };
      }
    }
    const receipt = this.calls.get(call.callId);
    if (!receipt)
      throw new RunError('EventSink');
    receipt.forget = forget;
    receipt.delivered = true;
    return result;
  }
  override async resultCommitted(call: ToolCall) {
    const receipt = this.calls.get(call.callId);
    if (!receipt) {
      throw this.receiptError(call, this.scopeIdentity, null, 'receipt_missing');
    }
    if (!receipt.delivered || receipt.call.name !== call.name || !equalJson(receipt.call.arguments, call.arguments)) {
      throw this.receiptError(call, receipt.scope, receipt.forget, 'receipt_identity_mismatch');
    }
    if (!receipt.acknowledged) {
      if (receipt.forget !== null) {
        try {
          this.registry.forget(receipt.scope, receipt.forget);
        } catch (cause) {
          throw this.receiptError(call, receipt.scope, receipt.forget, cause instanceof ProcessRegistryError && cause.kind === 'NotFound' ? 'process_not_found' : cause instanceof ProcessRegistryError && cause.kind === 'Busy' ? 'process_not_drained' : 'process_registry_unavailable');
        }
      }
      receipt.acknowledged = true;
    }
  }
}
