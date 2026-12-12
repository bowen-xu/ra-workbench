// Original compaction_hook_spill/tool.rs, c54f796. Read-only owned registration; native journal cutoff is never a model argument.
import { ToolExecutor, RunError, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/app-store.mts';
import type { HookWorkspaceSource } from '../compaction-hook-config/native/workspace.mts';
import type { AgentExecutionProfile } from '../execution-profile.mts';
import { ComposedToolExecutor } from '../composed-tools.mts';
import * as hookSpills from '../repository/hook-spills.mts';
import { NativeHookSpillStore } from './native.mts';
import * as toolArguments from '../tool-arguments.mts';

export const NAME = 'read_hook_output';

interface Arguments {
  artifact_id: string;
  offset: bigint;
  limit: bigint | null;
}
const argumentsShape = {
  kind: 'struct',
  denyUnknown: true,
  fields: {
    artifactId: { shape: { kind: 'uuid' } },
    offset: { shape: { kind: 'usize' }, default: 0n },
    limit: { shape: { kind: 'option', item: { kind: 'usize' } } },
  },
} as const;
export const ArgumentsSerde = defineSerde<Arguments>({
  kind: 'transform',
  shape: argumentsShape,
  decode(value) {
    const args = value as {
      artifactId: string;
      offset: bigint;
      limit: bigint | null;
    };
    return {
      artifact_id: args.artifactId,
      offset: args.offset,
      limit: args.limit,
    };
  },
  encode(value) {
    const args = value as Arguments;
    return {
      artifactId: args.artifact_id,
      offset: args.offset,
      limit: args.limit,
    };
  },
});

export class ReaderTool extends ToolExecutor {
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, readonly workspace: HookWorkspaceSource, readonly max_bytes: bigint) {
    super();
  }
  arguments(call: ToolCall): Arguments {
    if (call.name !== NAME)
      throw new RunError('ToolRejected');
    const args = toolArguments.decodeObject(call.arguments, 'Provide artifactId and optional offset and limit with the declared types.', ArgumentsSerde);
    if (isNilUuid(args.artifact_id) || args.limit !== null && (args.limit < 4n || args.limit > this.max_bytes)) {
      throw new RunError('ToolRejected');
    }
    return args;
  }
  definition(): ToolDefinition {
    return {
      namespace: null,
      name: NAME,
      description: 'Read preserved full hook output referenced by hook-artifact://UUID. Use the UUID as artifactId. Returns a UTF-8 byte slice, sha256, totalBytes and nextOffset; use nextOffset to continue. Only completed context in this conversation and exact model is readable; locator text does not grant access. This does not execute a hook or read arbitrary files.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['artifactId'],
        properties: {
          artifactId: { type: 'string', format: 'uuid' },
          offset: {
            type: 'integer',
            minimum: 0,
            description: 'UTF-8 byte boundary; default 0',
          },
          limit: {
            type: 'integer',
            minimum: 4,
            maximum: this.max_bytes,
            description: 'Maximum UTF-8 bytes; default up to 4096 within the frozen profile ceiling',
          },
        },
      },
    };
  }
  validate(call: ToolCall) {
    this.arguments(call);
  }
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    const args = this.arguments(call);
    let guard;
    try {
      guard = await this.store.connection();
    } catch {
      throw new RunError('EventSink');
    }
    let through: bigint;
    try {
      try {
        through = await hookSpills.invocationCutoff(guard.raw, this.record.conversation_id, this.record.turn_id);
      } catch {
        throw new RunError('ToolRejected');
      }
    } finally {
      await guard.close();
    }
    let slice;
    try {
      slice = await new NativeHookSpillStore(this.store).read({
        submission: this.record,
        through,
        artifact_id: args.artifact_id,
        offset: args.offset,
        limit: args.limit ?? (this.max_bytes < 4096n ? this.max_bytes : 4096n),
      }, record => this.workspace.authorizeArtifactRead(record));
    } catch {
      throw new RunError('ToolRejected');
    }
    const content = new TextDecoder().decode(encodeCanonicalJsonValue({
      text: slice.text,
      sha256: slice.sha256,
      totalBytes: slice.total_bytes,
      nextOffset: slice.next_offset,
    }));
    return { content, is_error: false };
  }
}

export function registration(store: AppStore, record: SubmissionRecord, profile: AgentExecutionProfile, workspace: HookWorkspaceSource | null, existing: OwnedToolRegistration): OwnedToolRegistration {
  if (!ownedValueEqual(profile.model, record.input.model)) {
    throw new RunError('ToolRejected');
  }
  if (workspace === null || !profile.capabilities.tools)
    return existing;
  const available = profile.limits.tool_output_bytes > 512n ? profile.limits.tool_output_bytes - 512n : 0n;
  const maxBytes = available / 6n < 65536n ? available / 6n : 65536n;
  if (maxBytes < 4n)
    throw new RunError('ToolRejected');
  const tool = new ReaderTool(store, record, workspace, maxBytes);
  const [current, executor] = existing.intoParts();
  const definitions = [tool.definition()];
  if (current.some(definition => definition.name === NAME)) {
    throw new RunError('ToolRejected');
  }
  const composed = new ComposedToolExecutor(executor, current, tool, definitions);
  return OwnedToolRegistration.new([...current, ...definitions], composed);
}
