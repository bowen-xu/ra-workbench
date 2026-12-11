// Original finite shell argument schemas and user-facing tool descriptions.
import type { ToolDefinition } from '@research-assistant/agent-core/model';
import { EXEC, PROCESS } from '../shell-tools.mts';

export function definitions(): ToolDefinition[] {
  const id = { type: 'string', format: 'uuid' };
  const wait = {
    type: 'integer',
    minimum: 0n,
    maximum: 60000n,
  };
  const action = (name: string, properties: Record<string, unknown>, fields: readonly string[]) => ({
    type: 'object',
    properties: {
      ...properties,
      action: { const: name, type: 'string' },
      process_id: id,
    },
    required: ['action', 'process_id', ...fields],
    additionalProperties: false,
  });
  return [
    {
      namespace: null,
      name: EXEC,
      description: 'Execute a shell command in the host-authorized working copy. Returns cumulative output and a processId while running. Poll for final output. No caller-selected environment or filesystem scope. terminal enables PTY semantics. Completed handles are released after the result is recorded.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            minLength: 1n,
            maxLength: 65536n,
          },
          terminal: { type: 'boolean' },
          yield_ms: wait,
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
    {
      namespace: null,
      name: PROCESS,
      description: 'Control an owned process. poll returns cumulative output, not a delta. write reports the exact accepted byte count; never replay the accepted prefix. close_input sends EOF only for pipes; terminal EOF requires the terminal control character. cancel requests termination; poll to confirm completion. Head/tail output is separated when bytes were omitted.',
      parameters: {
        type: 'object',
        oneOf: [
          action('poll', { yield_ms: wait }, ['yield_ms']),
          action('write', { text: { type: 'string', maxLength: 65536n } }, ['text']),
          action('close_input', {}, []),
          action('cancel', {}, []),
        ],
      },
    },
  ];
}
