// Original runner/tool_feedback.rs, Workbench c54f796. Codex e363b08c, Apache-2.0.
// Copyright 2025 OpenAI. Authorization rejections remain fatal at validation.
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ToolCall } from '../model/types.mts';
import { RunError } from './error.mts';
import type { ToolExecutor, ToolOutput } from './contracts.mts';
import { hasControl, rustTrim } from '../primitives.mts';

function output(code: string, message: string, retryable: boolean): ToolOutput {
  return {
    content: new TextDecoder().decode(encodeCanonicalJsonValue({
      code,
      message,
      retryable,
    })),
    is_error: true,
  };
}

export function invalidArguments(message: string): ToolOutput {
  return output('invalid_tool_arguments', message, true);
}

export function unknownTool(): ToolOutput {
  return output('unsupported_tool', 'No handler is registered for the requested tool name.', true);
}

export function unsupportedNamespace(): ToolOutput {
  return output('unsupported_tool', 'No handler is registered for the requested tool namespace.', true);
}

export function notStarted(): ToolOutput {
  return output('tool_not_started', 'Tool validation rejected this request before execution.', false);
}

export function stoppedBeforeStart(): ToolOutput {
  return output('tool_not_started', 'Preceding tool work stopped; this dependent call was not started.', false);
}

function checkedMessage(message: string): string {
  if (rustTrim(message) === '' || [...message].length > 1024 || hasControl(message)) {
    throw new RunError('ToolRejected');
  }
  return message;
}

export async function validate(tools: ToolExecutor, call: ToolCall): Promise<ToolOutput | null> {
  try {
    await tools.validate(call);
    return null;
  } catch (error) {
    if (error instanceof RunError && error.code === 'ToolNotFound') {
      return unknownTool();
    }
    if (error instanceof RunError && error.code === 'ToolArguments') {
      return invalidArguments(checkedMessage(error.detail ?? ''));
    }
    throw error;
  }
}

export interface Execution {
  readonly output: ToolOutput;
  readonly receipt_required: boolean;
  readonly canceled: boolean;
}

export async function execute(tools: ToolExecutor, call: ToolCall): Promise<Execution> {
  const receipt_required = tools.requiresResultReceipt(call);
  try {
    return {
      output: await tools.authorizeAndExecute(call),
      receipt_required,
      canceled: false,
    };
  } catch (error) {
    if (!(error instanceof RunError))
      throw error;
    let result: ToolOutput;
    switch (error.code) {
      case 'ToolArguments':
        result = invalidArguments(checkedMessage(error.detail ?? ''));
        break;
      case 'ToolRejected':
        result = output('tool_rejected', '工具请求被当前执行策略拒绝。', false);
        break;
      case 'ToolNotFound':
        result = unknownTool();
        break;
      case 'ToolUnavailable':
        result = output('tool_unavailable', '工具当前不可用。', true);
        break;
      case 'Model':
        if (error.modelError?.code === 'Canceled') {
          return {
            output: output('tool_canceled', '工具调用已取消。', false),
            receipt_required: false,
            canceled: true,
          };
        }
        throw error;
      default: throw error;
    }
    return {
      output: result,
      receipt_required: false,
      canceled: false,
    };
  }
}
