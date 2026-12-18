import { checkModelSignal, type ToolCall, type ToolDefinition } from '@research-assistant/agent-core/model';
import { RunError, ToolExecutor, ToolNameResolution, type ToolOutput } from '@research-assistant/agent-core/runner';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { encodeCanonicalJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../storage/index.mts';
import { ComposedToolExecutor } from './composed-tools.mts';
import {
  activateConversationGoal,
  getConversationGoal,
  isGoalModeAllowedForConversation,
  updateConversationGoalByModel,
  type ConversationGoalRecord,
} from './goal-state.mts';

export const CREATE_GOAL_TOOL_NAME = 'research_create_goal';
export const GET_GOAL_TOOL_NAME = 'research_get_goal';
export const UPDATE_GOAL_TOOL_NAME = 'research_update_goal';

function encodeJson(value: JsonValue): string {
  return Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8');
}

function serializeGoal(goal: ConversationGoalRecord | null): JsonValue {
  if (goal === null) {
    return { goal: null };
  }
  return {
    goal: {
      conversationId: goal.conversationId,
      objective: goal.objective,
      status: goal.status,
      summary: goal.summary,
      tokenBudget: goal.tokenBudget,
      tokensUsed: goal.tokensUsed,
      timeUsedSeconds: goal.timeUsedSeconds,
      continuationCount: goal.continuationCount,
      maxContinuations: goal.maxContinuations,
      remainingContinuations: Math.max(0, goal.maxContinuations - goal.continuationCount),
      createdAtMs: goal.createdAtMs,
      updatedAtMs: goal.updatedAtMs,
    },
  };
}

function parseOptionalPositiveInteger(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'bigint') {
    if (value < 1n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RunError('ToolArguments', 'token_budget must be a positive integer.');
    }
    return Number(value);
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 1 || value > Number.MAX_SAFE_INTEGER) {
      throw new RunError('ToolArguments', 'token_budget must be a positive integer.');
    }
    return value;
  }
  throw new RunError('ToolArguments', 'token_budget must be a positive integer or null.');
}

export interface GoalToolsOptions {
  readonly defaultAllowed?: boolean;
}

export class GoalTools extends ToolExecutor {
  private readonly defaultAllowed: boolean;

  constructor(
    private readonly store: AppStore,
    private readonly conversationId: string,
    options?: GoalToolsOptions,
  ) {
    super();
    this.defaultAllowed = options?.defaultAllowed ?? true;
  }

  definitions(): readonly ToolDefinition[] {
    return [
      {
        namespace: null,
        name: CREATE_GOAL_TOOL_NAME,
        description:
          'Create or replace the durable Goal Mode objective for this conversation. ONLY call this tool when the user explicitly asks for a sustained autonomous goal or requests replacing the current goal objective; do not arbitrarily invent goals on your own.',
        parameters: {
          type: 'object',
          properties: {
            objective: {
              type: 'string',
              description: 'Clear, verifiable objective requested by the user for autonomous Goal Mode execution.',
            },
            token_budget: {
              type: 'integer',
              minimum: 1,
              description: 'Optional cumulative token budget ceiling for this goal. Omit for no token budget cap.',
            },
          },
          required: ['objective'],
          additionalProperties: false,
        },
      },
      {
        namespace: null,
        name: GET_GOAL_TOOL_NAME,
        description:
          'Read the active Goal Mode contract for this conversation, including the objective, current status, token usage, elapsed time, and remaining automatic continuation budget.',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      },
      {
        namespace: null,
        name: UPDATE_GOAL_TOOL_NAME,
        description:
          'Settle the active Goal Mode contract once work is genuinely complete or blocked. Set status="complete" only after verifying every requirement against real tool results, or status="blocked" when a concrete external or authorization blocker prevents completion.',
        parameters: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['complete', 'blocked'],
              description: 'Terminal model-reported status for the active goal.',
            },
            summary: {
              type: 'string',
              description: 'Concise verification summary (when complete) or concrete blocker explanation (when blocked).',
            },
          },
          required: ['status', 'summary'],
          additionalProperties: false,
        },
      },
    ];
  }

  override resolveName(name: string): ToolNameResolution {
    if (
      name === CREATE_GOAL_TOOL_NAME ||
      name === GET_GOAL_TOOL_NAME ||
      name === UPDATE_GOAL_TOOL_NAME
    ) {
      return ToolNameResolution.Registered;
    }
    return ToolNameResolution.NotFound;
  }

  override supportsParallel(call: ToolCall): boolean {
    return call.name === GET_GOAL_TOOL_NAME;
  }

  override cancellationSafeToDrop(call: ToolCall): boolean {
    return call.name === GET_GOAL_TOOL_NAME;
  }

  validate(call: ToolCall): void {
    if (
      call.namespace !== null ||
      (call.name !== CREATE_GOAL_TOOL_NAME &&
        call.name !== GET_GOAL_TOOL_NAME &&
        call.name !== UPDATE_GOAL_TOOL_NAME)
    ) {
      throw new RunError('ToolRejected');
    }
    if (!isJsonObject(call.arguments)) {
      throw new RunError('ToolArguments', 'Goal tool arguments must be a JSON object.');
    }
    if (call.name === GET_GOAL_TOOL_NAME) {
      if (Object.keys(call.arguments).length !== 0) {
        throw new RunError('ToolArguments', 'research_get_goal expects an empty JSON object {}.');
      }
      return;
    }
    if (call.name === CREATE_GOAL_TOOL_NAME) {
      for (const key of Object.keys(call.arguments)) {
        if (key !== 'objective' && key !== 'token_budget') {
          throw new RunError('ToolArguments', `Unexpected argument "${key}" for research_create_goal.`);
        }
      }
      const { objective, token_budget } = call.arguments;
      if (typeof objective !== 'string' || objective.trim() === '') {
        throw new RunError('ToolArguments', 'research_create_goal requires a non-empty objective string.');
      }
      parseOptionalPositiveInteger(token_budget);
      return;
    }
    for (const key of Object.keys(call.arguments)) {
      if (key !== 'status' && key !== 'summary') {
        throw new RunError('ToolArguments', `Unexpected argument "${key}" for research_update_goal.`);
      }
    }
    const { status, summary } = call.arguments;
    if ((status !== 'complete' && status !== 'blocked') || typeof summary !== 'string' || summary.trim() === '') {
      throw new RunError(
        'ToolArguments',
        'research_update_goal requires status ("complete" | "blocked") and a non-empty summary string.',
      );
    }
  }

  async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    checkModelSignal(signal);
    this.validate(call);

    const allowed = await isGoalModeAllowedForConversation(
      this.store,
      this.conversationId,
      this.defaultAllowed,
    );
    if (!allowed) {
      return {
        content: encodeJson({
          error: 'Goal Mode is not allowed for this conversation.',
        }),
        is_error: true,
      };
    }

    if (call.name === CREATE_GOAL_TOOL_NAME) {
      const args = call.arguments as {
        readonly objective: string;
        readonly token_budget?: number | bigint | null;
      };
      try {
        const tokenBudget = parseOptionalPositiveInteger(args.token_budget);
        const created = await activateConversationGoal(
          this.store,
          this.conversationId,
          args.objective.trim(),
          undefined,
          tokenBudget,
        );
        return {
          content: encodeJson(serializeGoal(created)),
          is_error: false,
        };
      } catch (cause) {
        return {
          content: encodeJson({
            error: typeof cause === 'string'
              ? cause
              : cause instanceof Error
                ? cause.message
                : 'Failed to create conversation goal.',
          }),
          is_error: true,
        };
      }
    }

    if (call.name === GET_GOAL_TOOL_NAME) {
      try {
        const goal = await getConversationGoal(this.store, this.conversationId);
        return {
          content: encodeJson(serializeGoal(goal)),
          is_error: false,
        };
      } catch (cause) {
        return {
          content: encodeJson({
            error: cause instanceof Error ? cause.message : 'Failed to read conversation goal.',
          }),
          is_error: true,
        };
      }
    }

    const args = call.arguments as {
      readonly status: 'complete' | 'blocked';
      readonly summary: string;
    };
    try {
      const updated = await updateConversationGoalByModel(this.store, this.conversationId, {
        status: args.status,
        summary: args.summary.trim(),
      });
      return {
        content: encodeJson(serializeGoal(updated)),
        is_error: false,
      };
    } catch (cause) {
      return {
        content: encodeJson({
          error: cause instanceof Error ? cause.message : 'Failed to update conversation goal.',
        }),
        is_error: true,
      };
    }
  }
}

export function goalToolRegistration(
  store: AppStore,
  conversationId: string,
  existing: OwnedToolRegistration,
  options?: GoalToolsOptions,
): OwnedToolRegistration {
  const goalTools = new GoalTools(store, conversationId, options);
  const goalDefinitions = goalTools.definitions();
  const [definitions, tools] = existing.intoParts();
  return OwnedToolRegistration.new(
    [...definitions, ...goalDefinitions],
    new ComposedToolExecutor(tools, definitions, goalTools, goalDefinitions),
  );
}
