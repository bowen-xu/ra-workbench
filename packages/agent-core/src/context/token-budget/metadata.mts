// Original reserved context envelope from token_budget/metadata.rs, c54f796; Codex e363b08c, Apache-2.0.
import { ModelError } from '../../model/types.mts';
import type { ModelMessage } from '../../model/types.mts';
import { normalizeUuid } from '../../conversation/identity.mts';
import { isNilUuid } from '../../primitives.mts';

export interface TokenBudgetContextFields {
  readonly conversation_id: string;
  readonly first_window_id: string;
  readonly previous_window_id: string | null;
  readonly window_id: string;
  readonly thread_hint: string | null;
}

export class TokenBudgetContext implements TokenBudgetContextFields {
  readonly conversation_id: string;
  readonly first_window_id: string;
  readonly previous_window_id: string | null;
  readonly window_id: string;
  readonly thread_hint: string | null;
  constructor(value: TokenBudgetContextFields) {
    this.conversation_id = value.conversation_id;
    this.first_window_id = value.first_window_id;
    this.previous_window_id = value.previous_window_id;
    this.window_id = value.window_id;
    this.thread_hint = value.thread_hint;
  }
  static fromBody(input: string): TokenBudgetContext | null {
    const prefix = '<context_window>\n', suffix = '\n</context_window>';
    if (!input.startsWith(prefix))
      return null;
    if (!input.endsWith(suffix))
      throw new ModelError('InvalidRequest');
    const body = input.slice(prefix.length, -suffix.length);
    const lines: string[] = [];
    let start = 0;
    for (let count = 0; count < 3; count++) {
      const end = body.indexOf('\n', start);
      if (end === -1)
        break;
      lines.push(body.slice(start, end));
      start = end + 1;
    }
    lines.push(body.slice(start));
    const identity = (line: string | undefined, marker: string): string => {
      if (line === undefined || !line.startsWith(marker)) {
        throw new ModelError('InvalidRequest');
      }
      let id: string;
      try {
        id = normalizeUuid(line.slice(marker.length));
      } catch {
        throw new ModelError('InvalidRequest');
      }
      if (isNilUuid(id))
        throw new ModelError('InvalidRequest');
      return id;
    };
    const conversation_id = identity(lines[0], 'Thread id: ');
    const first_window_id = identity(lines[1], 'First context window id: ');
    const window_id = identity(lines[2], 'Current context window id: ');
    const remaining = lines[3];
    let previous_window_id: string | null = null;
    let thread_hint: string | null = remaining ?? null;
    if (remaining !== undefined && first_window_id !== window_id && remaining.startsWith('Previous context window id: ')) {
      const end = remaining.indexOf('\n');
      previous_window_id = identity(end === -1 ? remaining : remaining.slice(0, end), 'Previous context window id: ');
      thread_hint = end === -1 ? null : remaining.slice(end + 1);
    }
    return new TokenBudgetContext({
      conversation_id,
      first_window_id,
      previous_window_id,
      window_id,
      thread_hint,
    });
  }
  intoMessage(): ModelMessage {
    const lines = [
      `Thread id: ${this.conversation_id}`,
      `First context window id: ${this.first_window_id}`,
      `Current context window id: ${this.window_id}`,
    ];
    if (this.previous_window_id !== null) {
      lines.push(`Previous context window id: ${this.previous_window_id}`);
    }
    if (this.thread_hint !== null)
      lines.push(this.thread_hint);
    return {
      kind: 'developer',
      text: `<context_window>\n${lines.join('\n')}\n</context_window>`,
    };
  }
}
