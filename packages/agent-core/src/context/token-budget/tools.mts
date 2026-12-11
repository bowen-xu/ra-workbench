// Original token_budget/tools.rs, c54f796; Codex handlers/specs e363b08c, Apache-2.0.
import type { ToolCall, ToolDefinition } from '../../model/types.mts';
import { RunError } from '../../runner/index.mts';
import { ToolExecutor } from '../../runner/index.mts';
import type { ToolOutput } from '../../runner/index.mts';
import { ToolRegistration } from '../../tool-registry.mts';

export const NEW_CONTEXT = 'new_context';
export const GET_CONTEXT_REMAINING = 'get_context_remaining';

export interface TokenBudgetToolRuntime {
  requestNewWindow(signal?: AbortSignal): Promise<void>;
  tokensRemaining(signal?: AbortSignal): Promise<bigint | null>;
}

export class TokenBudgetTools extends ToolExecutor {
  constructor(readonly runtime: TokenBudgetToolRuntime | null) {
    super();
  }
  static new(runtime: TokenBudgetToolRuntime | null): TokenBudgetTools {
    return new TokenBudgetTools(runtime);
  }
  registration(): ToolRegistration {
    const specifications: readonly (readonly [string, string])[] = [
      [NEW_CONTEXT, 'Start a new context window. Does not clear, reset, or otherwise affect environment state.'],
      [GET_CONTEXT_REMAINING, 'Get the remaining tokens in the current context window.'],
    ];
    const definitions: ToolDefinition[] = this.runtime === null ? [] : specifications.map(([name, description]) => ({
      namespace: null,
      name,
      description,
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    }));
    return ToolRegistration.new(definitions, this);
  }
  validate(call: ToolCall): void {
    if (this.runtime === null || ![NEW_CONTEXT, GET_CONTEXT_REMAINING].includes(call.name)) {
      throw new RunError('ToolRejected');
    }
    if (call.arguments === null || typeof call.arguments !== 'object' || Array.isArray(call.arguments) || Object.keys(call.arguments).length !== 0) {
      throw new RunError('ToolArguments', 'This context tool takes an empty object and no other arguments.');
    }
  }
  async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    this.validate(call);
    const runtime = this.runtime;
    if (runtime === null)
      throw new RunError('ToolRejected');
    let content: string;
    if (call.name === NEW_CONTEXT) {
      await runtime.requestNewWindow(signal);
      content = 'A new context window will start without summarizing conversation history.';
    } else if (call.name === GET_CONTEXT_REMAINING) {
      const tokens = await runtime.tokensRemaining(signal);
      content = tokens === null
        ? 'You have unknown tokens left in this context window.' : `You have ${tokens} tokens left in this context window.`;
    } else {
      throw new RunError('ToolRejected');
    }
    return { content, is_error: false };
  }
}
