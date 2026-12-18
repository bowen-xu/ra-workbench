import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { ToolDefinition } from '@research-assistant/agent-core/model';

export const SPAWN_AGENT_TOOL = 'research_spawn_agent';
export const WAIT_AGENT_TOOL = 'research_wait_agent';
export const SEND_INPUT_TOOL = 'research_send_input';
export const CLOSE_AGENT_TOOL = 'research_close_agent';

export const COLLAB_TOOL_NAMES: ReadonlySet<string> = new Set([
  SPAWN_AGENT_TOOL,
  WAIT_AGENT_TOOL,
  SEND_INPUT_TOOL,
  CLOSE_AGENT_TOOL,
]);

/** Codex `[agents]` defaults: root can spawn direct children (`max_depth = 1`), up to 6 active open slots per parent. */
export const MAX_SUBAGENT_DEPTH = 1;
export const MAX_OPEN_SUBAGENTS = 6;
export const DEFAULT_SUBAGENT_MODEL_CALLS = 48n;
export const DEFAULT_SUBAGENT_TOOL_CALLS = 64n;
export const SUBAGENT_MAX_RESPONSE_TOOL_CALLS = 32n;
export const LARGE_WINDOW_SUBAGENT_MAX_OUTPUT_TOKENS = 32768;
export const DEFAULT_WAIT_TIMEOUT_MS = 300_000n;
export const MIN_WAIT_TIMEOUT_MS = 1_000n;
export const MAX_WAIT_TIMEOUT_MS = 600_000n;
/** Keep single tool result below Codex 10k-token (~48 KB) per-tool-output middle-truncation threshold. */
export const MAX_WAIT_OUTPUT_BYTES = 45_000;
export const MAX_FORK_CONTEXT_CHARS = 24_000;

export type SubagentRole = 'explorer' | 'worker' | 'default';

export interface SubagentFocus {
  fileId: string | null;
  sourceId: string | null;
  path: string | null;
  startPage: bigint | null;
  endPage: bigint | null;
}

export interface SpawnAgentArgs {
  title: string;
  message: string;
  agentType: string | null;
  forkContext: boolean;
  focus: SubagentFocus | null;
}

export interface WaitAgentArgs {
  ids: readonly string[];
  timeoutMs: bigint | null;
}

export interface SendInputArgs {
  agentId: string;
  message: string;
  interrupt: boolean;
}

export interface CloseAgentArgs {
  agentId: string | null;
  ids: readonly string[] | null;
}

const optionalString = { shape: { kind: 'option', item: { kind: 'string' } }, default: null } as const;
const optionalUsize = { shape: { kind: 'option', item: { kind: 'usize' } }, default: null } as const;

export const SubagentFocusSerde = defineSerde<SubagentFocus>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    fileId: optionalString,
    sourceId: optionalString,
    path: optionalString,
    startPage: optionalUsize,
    endPage: optionalUsize,
  },
});

export const SpawnAgentArgsSerde = defineSerde<SpawnAgentArgs>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    title: { shape: { kind: 'string' } },
    message: { shape: { kind: 'string' } },
    agentType: optionalString,
    forkContext: { shape: { kind: 'bool' }, default: false },
    focus: { shape: { kind: 'option', item: SubagentFocusSerde.shape }, default: null },
  },
});

export const WaitAgentArgsSerde = defineSerde<WaitAgentArgs>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    ids: { shape: { kind: 'array', item: { kind: 'string' } } },
    timeoutMs: optionalUsize,
  },
});

export const SendInputArgsSerde = defineSerde<SendInputArgs>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    agentId: { shape: { kind: 'string' } },
    message: { shape: { kind: 'string' } },
    interrupt: { shape: { kind: 'bool' }, default: false },
  },
});

export const CloseAgentArgsSerde = defineSerde<CloseAgentArgs>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    agentId: optionalString,
    ids: {
      shape: {
        kind: 'option',
        item: { kind: 'array', item: { kind: 'string' } },
      },
      default: null,
    },
  },
});

export function collabToolDefinitions(): ToolDefinition[] {
  return [
    {
      namespace: null,
      name: SPAWN_AGENT_TOOL,
      description:
        'Spawn a background subagent thread in its own isolated context window and return its agentId immediately. ' +
        'Up to 6 unclosed subagents can be open simultaneously per conversation; call research_spawn_agent multiple times in parallel to fan out across independent slices, then synchronize with research_wait_agent and free slots with research_close_agent. ' +
        'Roles: "explorer" (default, strictly read-only evidence & technical extraction, cannot modify files or notes), "worker" (scoped authoring/execution with full read-write access to isolated target resources), or "default". ' +
        'Optional focus scopes the subagent to a specific authorized resource location (fileId/sourceId/path and optional 1-based PDF startPage..endPage range), passing only the location metadata so the subagent reads the assigned pages itself via research_read_source (never copy raw document text into message).',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            minLength: 1n,
            maxLength: 160n,
            description: 'Concise human-readable title describing this subagent task and slice.',
          },
          message: {
            type: 'string',
            minLength: 1n,
            maxLength: 32768n,
            description: 'Self-contained task instructions and required output structure for the subagent.',
          },
          agentType: {
            type: 'string',
            enum: ['explorer', 'worker', 'default'],
            description: 'Built-in subagent role. Defaults to "explorer" (read-only research and extraction).',
          },
          forkContext: {
            type: 'boolean',
            description: 'When true, injects a bounded digest of prior parent turns. Defaults to false (clean focused context).',
          },
          focus: {
            type: 'object',
            properties: {
              fileId: { type: 'string', description: 'Authorized attachment fileId to focus on.' },
              sourceId: { type: 'string', description: 'Authorized sourceId to focus on.' },
              path: { type: 'string', description: 'Authorized source:// path to focus on.' },
              startPage: { type: 'integer', minimum: 1n, description: '1-based inclusive PDF start page assigned to this subagent.' },
              endPage: { type: 'integer', minimum: 1n, description: '1-based inclusive PDF end page assigned to this subagent.' },
            },
            additionalProperties: false,
          },
        },
        required: ['title', 'message'],
        additionalProperties: false,
      },
    },
    {
      namespace: null,
      name: WAIT_AGENT_TOOL,
      description:
        'Wait for one or more spawned subagents (by agentId) to finish their current turn and return their status, call counts, and final output. ' +
        'Each single research_wait_agent call has a ~45 KB output ceiling (matching the 10k-token per-tool-result transport cap); when collecting verbose reports from multiple explorer subagents, emit parallel 1-ID research_wait_agent({ ids: [singleId] }) calls in the same response so every subagent receives the full 45 KB budget concurrently with zero truncation. ' +
        'Returns early with timedOut=true if timeoutMs elapses (leaving unfinished subagents running), or interruptedByUserInput=true if new user steering arrives.',
      parameters: {
        type: 'object',
        properties: {
          ids: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1n,
            maxItems: 16n,
            description: 'List of agentId UUIDs returned by research_spawn_agent.',
          },
          timeoutMs: {
            type: 'integer',
            minimum: MIN_WAIT_TIMEOUT_MS,
            maximum: MAX_WAIT_TIMEOUT_MS,
            description: 'Maximum wait duration in milliseconds (1000–600000, defaults to 300000).',
          },
        },
        required: ['ids'],
        additionalProperties: false,
      },
    },
    {
      namespace: null,
      name: SEND_INPUT_TOOL,
      description:
        'Send a follow-up instruction to an existing unclosed subagent. If the subagent finished its previous turn, starts a new turn in its preserved context; if it is currently running, queues same-turn steering (or cancels and restarts when interrupt=true).',
      parameters: {
        type: 'object',
        properties: {
          agentId: { type: 'string', description: 'Target subagent UUID.' },
          message: {
            type: 'string',
            minLength: 1n,
            maxLength: 32768n,
            description: 'Follow-up message or instruction.',
          },
          interrupt: {
            type: 'boolean',
            description: 'When true and the subagent is currently running, interrupts its current turn before starting a fresh turn with message.',
          },
        },
        required: ['agentId', 'message'],
        additionalProperties: false,
      },
    },
    {
      namespace: null,
      name: CLOSE_AGENT_TOOL,
      description:
        'Close one or more subagents (canceling any active turn) and release their open thread slots so subsequent waves of subagents can be spawned within the 6-thread limit.',
      parameters: {
        type: 'object',
        properties: {
          agentId: { type: 'string', description: 'Single subagent UUID to close.' },
          ids: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1n,
            maxItems: 16n,
            description: 'Batch of subagent UUIDs to close.',
          },
        },
        additionalProperties: false,
      },
    },
  ];
}
