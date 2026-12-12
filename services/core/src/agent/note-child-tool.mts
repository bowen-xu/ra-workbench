// Original note_child_tool.rs: bounded child delegation for note resources.
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { SpawnRequest } from '@research-assistant/agent-core/subtasks';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { RunError, ToolExecutor, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { decodeObject } from './tool-arguments.mts';
import type { AppStore } from '../storage/index.mts';
import type { AgentModelResolver } from './model.mts';
import type { AgentSessionService } from './service.mts';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { Resource } from './note-submission/source.mts';
import * as creation from './child-creation.mts';
import * as commands from './note-child-commands.mts';
import type { McpToolProvider } from './mcp-runtime.mts';

export const SPAWN_SUBTASK = 'research_spawn_subtask';
const SpawnArgsSerde = defineSerde<{
  prompt: string;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: { prompt: { shape: { kind: 'string' } } },
});

export interface Context {
  readonly store: AppStore;
  readonly catalog: SqliteConversationCatalog;
  readonly models: AgentModelResolver;
  readonly sessions: AgentSessionService;
  readonly parentConversationId: string;
  readonly parentTurnId: string;
  readonly contextSnapshotId: string;
  readonly resource: Resource;
  readonly fallback: ToolExecutor;
  readonly mcp: McpToolProvider | null;
  readonly record: SubmissionRecord;
}

export function definition(): ToolDefinition {
  return {
    namespace: null,
    name: SPAWN_SUBTASK,
    description: 'Delegate a bounded task to a separate child conversation for the current frozen note resource. The child cannot expand the parent scope or budget.',
    parameters: {
      type: 'object',
      properties: { prompt: {
          type: 'string',
          minLength: 1n,
          maxLength: 16384n,
        } },
      required: ['prompt'],
      additionalProperties: false,
    },
  };
}

export class NoteChildTool extends ToolExecutor {
  constructor(readonly context: Context) {
    super();
  }
  private parse(call: ToolCall): {
    prompt: string;
  } {
    if (call.name !== SPAWN_SUBTASK || encodeCanonicalJsonValue(call.arguments).length > 32 * 1024) {
      throw new RunError('ToolRejected');
    }
    const args = decodeObject(call.arguments, 'Provide the required prompt string; no extra fields are accepted.', SpawnArgsSerde);
    try {
      new SpawnRequest({
        prompt: args.prompt,
        context_snapshot_id: this.context.contextSnapshotId,
        model_calls: 1n,
        tool_calls: 1n,
        approved_servers: this.context.mcp?.approvedServers() ?? new Set(),
      }).validate();
    } catch {
      throw new RunError('ToolRejected');
    }
    return args;
  }
  override childCreationIntent(call: ToolCall) {
    if (call.name !== SPAWN_SUBTASK) {
      return this.context.fallback.childCreationIntent(call);
    }
    const resource = this.context.resource.kind === 'page' ? { kind: 'note' as const, resourceId: this.context.resource.id() } : { kind: 'readingNote' as const, resourceId: this.context.resource.id() };
    return creation.intent(creation.noteToolChildId(this.context.parentTurnId, call.callId), resource, creation.Host.Note);
  }
  override validate(call: ToolCall): void | Promise<void> {
    if (call.name === SPAWN_SUBTASK) {
      this.parse(call);
    } else {
      return this.context.fallback.validate(call);
    }
  }
  override async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    if (call.name !== SPAWN_SUBTASK) {
      return this.context.fallback.authorizeAndExecute(call, signal);
    }
    const args = this.parse(call);
    const child = creation.noteToolChildId(this.context.parentTurnId, call.callId);
    const approvedServers = this.context.mcp?.approvedServers() ?? new Set<string>();
    try {
      const response = this.context.resource.kind === 'page'
        ? await commands.spawnNoteChildWithId(this.context.store, this.context.catalog, this.context.models, this.context.sessions, {
          parentConversationId: this.context.parentConversationId,
          parentTurnId: this.context.parentTurnId,
          pageId: this.context.resource.id(),
          prompt: args.prompt,
          approvedServers,
        }, child)
        : await commands.spawnLinkedNoteChildWithId(this.context.store, this.context.catalog, this.context.models, this.context.sessions, {
          parentConversationId: this.context.parentConversationId,
          parentTurnId: this.context.parentTurnId,
          readingNoteId: this.context.resource.id(),
          prompt: args.prompt,
          approvedServers,
        }, child);
      return {
        content: Buffer.from(commands.ResponseSerde.encode(response)).toString('utf8'),
        is_error: false,
      };
    } catch (cause) {
      if (cause instanceof RunError)
        throw cause;
      if (!(cause instanceof commands.Error))
        throw cause;
      if ([
        "CatalogMutation",
        "ChildSubmissionUnconfirmed",
        "ArchiveMutation",
        "ChildTrackingUnconfirmed",
      ].includes(cause.kind)) {
        throw new RunError('ToolOutcomeUnknown');
      }
      return {
        content: Buffer.from(commands.ErrorSerde.encode(cause)).toString('utf8'),
        is_error: true,
      };
    }
  }
  override async resultCommitted(call: ToolCall): Promise<void> {
    if (call.name !== SPAWN_SUBTASK) {
      return this.context.fallback.resultCommitted(call);
    }
  }
}
