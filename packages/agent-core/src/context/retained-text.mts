// Original retained_text.rs, c54f796; Codex e363b08c compact_remote_v2.rs, Apache-2.0.
import type { ContentPart, ModelMessage } from '../model/types.mts';
import { truncateMiddleTokens } from '../model/tool-output.mts';
import { CompactionFailure } from './compaction-strategy.mts';
import { utf8Length } from '../primitives.mts';

export interface RetainedTextPolicy {
  maxTokens(): bigint;
  tokens(text: string): bigint;
  truncate(text: string, tokens: bigint): string;
}

export class Utf8RetainedTextPolicy implements RetainedTextPolicy {
  constructor(readonly max_tokens: bigint) { }
  maxTokens(): bigint {
    return this.max_tokens;
  }
  tokens(text: string): bigint {
    return (utf8Length(text) + 3n) / 4n;
  }
  // Same original Codex floor/ceil UTF-8 boundary and extra-marker rule as tool_output.rs.
  truncate(text: string, tokens: bigint): string {
    return truncateMiddleTokens(text, tokens);
  }
}

export function retainUsers(users: readonly ModelMessage[], policy: RetainedTextPolicy): ModelMessage[] {
  let remaining = policy.maxTokens();
  if (remaining === 0n)
    throw new CompactionFailure('InvalidBudget');
  const kept: ModelMessage[] = [];
  for (const user of [...users].reverse()) {
    if (user.kind !== 'user')
      throw new CompactionFailure('InvalidOutput');
    if (remaining === 0n)
      continue;
    let cost = 0n;
    for (const part of user.content) {
      cost += part.kind === 'text' ? policy.tokens(part.text) : 0n;
      if (cost > (1n << 64n) - 1n)
        throw new CompactionFailure('InvalidBudget');
    }
    if (cost === 0n)
      cost = 1n;
    if (cost <= remaining) {
      remaining -= cost;
      kept.push(structuredClone(user));
      continue;
    }
    const selected: ContentPart[] = [];
    for (const part of user.content) {
      if (part.kind === 'text') {
        if (remaining === 0n)
          continue;
        const partCost = policy.tokens(part.text);
        let text: string;
        if (partCost <= remaining) {
          remaining -= partCost;
          text = part.text;
        } else {
          text = policy.truncate(part.text, remaining);
          remaining = 0n;
        }
        if (text !== '')
          selected.push({ kind: 'text', text });
      } else {
        selected.push(structuredClone(part));
      }
    }
    if (selected.length !== 0) {
      kept.push({
        kind: 'user',
        content: selected,
        sourceItemId: user.sourceItemId,
      });
    }
    remaining = 0n;
  }
  return kept.reverse();
}

export function retainUsersWithByteBudget(users: readonly ModelMessage[], policy: RetainedTextPolicy, maxBytes: bigint, measure: (messages: readonly ModelMessage[]) => bigint | null): ModelMessage[] {
  if (maxBytes === 0n)
    throw new CompactionFailure('InvalidBudget');
  const fits = (messages: readonly ModelMessage[]): boolean => {
    const bytes = measure(messages);
    if (bytes === null)
      throw new CompactionFailure('InvalidBudget');
    return bytes <= maxBytes;
  };
  const full = retainUsers(users, policy);
  if (users.length !== 0 && full.length === 0) {
    throw new CompactionFailure('InvalidOutput');
  }
  if (fits(full))
    return full;
  let max = 1n;
  const limited: RetainedTextPolicy = {
    maxTokens: () => max,
    tokens: text => policy.tokens(text),
    truncate: (text, tokens) => policy.truncate(text, tokens),
  };
  let best = retainUsers(users, limited);
  if (best.length === 0 || !fits(best)) {
    throw new CompactionFailure('InvalidBudget');
  }
  let low = 2n;
  let high = policy.maxTokens() > 0n ? policy.maxTokens() - 1n : 0n;
  while (low <= high) {
    const middle = low + (high - low) / 2n;
    max = middle;
    const candidate = retainUsers(users, limited);
    if (candidate.length !== 0 && fits(candidate)) {
      best = candidate;
      low = middle + 1n;
    } else {
      high = middle - 1n;
    }
  }
  return best;
}
