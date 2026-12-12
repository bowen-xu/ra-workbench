// Port of model/tool_output.rs at Workbench c54f79601cc6bd5fb778b939535a4ef95dd32d70.
// Middle truncation adapted from OpenAI Codex e363b08c9175ac1cbe5893615dd2cb9ddf95043b,
// codex-rs/utils/string/src/truncate.rs, Apache-2.0. Copyright 2025 OpenAI.
import type { ModelMessage } from './types.mts';
import { utf8Length } from '../primitives.mts';

const USIZE_MAX = (1n << 64n) - 1n;
export type ToolOutputPolicy = {
  readonly kind: 'bytes' | 'tokens';
  readonly limit: bigint;
};

function splitMiddle(input: string, maxBytes: bigint): readonly [number, number, bigint] {
  const leftBudget = maxBytes / 2n;
  const rightStart = utf8Length(input) > maxBytes - leftBudget ? utf8Length(input) - (maxBytes - leftBudget) : 0n;
  let leftEnd = 0;
  let rightBegin = input.length;
  let removed = 0n;
  let rightSeen = false;
  let byteIndex = 0n;
  let charIndex = 0;
  for (const character of input) {
    const size = utf8Length(character), next = charIndex + character.length;
    if (byteIndex + size <= leftBudget) {
      leftEnd = next;
    } else if (byteIndex >= rightStart) {
      if (!rightSeen) {
        rightBegin = charIndex;
        rightSeen = true;
      }
    } else if (removed < USIZE_MAX)
      removed += 1n;
    byteIndex += size;
    charIndex = next;
  }
  return [leftEnd, Math.max(rightBegin, leftEnd), removed];
}
/** Marker bytes are additional to retained input, exactly as in the original. */
export function truncateMiddleChars(input: string, maxBytes: bigint): string {
  if (input === '' || (maxBytes > 0n && utf8Length(input) <= maxBytes))
    return input;
  const [left, right, removed] = splitMiddle(input, maxBytes);
  return input.slice(0, left) + '…' + removed + ' chars truncated…' + input.slice(right);
}

export function truncateMiddleTokens(input: string, maxTokens: bigint): string {
  if (input === '')
    return '';
  const maxBytes = maxTokens > USIZE_MAX / 4n ? USIZE_MAX : maxTokens * 4n;
  if (maxBytes > 0n && utf8Length(input) <= maxBytes)
    return input;
  const [left, right] = splitMiddle(input, maxBytes);
  const removedBytes = utf8Length(input) > maxBytes ? utf8Length(input) - maxBytes : 0n;
  const rounded = removedBytes > USIZE_MAX - 3n ? USIZE_MAX : removedBytes + 3n;
  return input.slice(0, left) + '…' + rounded / 4n + ' tokens truncated…' + input.slice(right);
}

function isTokenToolOutput(input: string, view: string): boolean {
  const end = ' tokens truncated…', checkedLengths = new Set<number>();
  let position = -1;
  while ((position = view.indexOf('…', position + 1)) >= 0) {
    const tail = view.slice(position + 1);
    const digits = /^[0-9]*/u.exec(tail)?.[0] ?? '';
    const length = digits.length;
    if (length === 0 || length > 20 || !tail.slice(length).startsWith(end) || checkedLengths.has(length)) {
      continue;
    }
    checkedLengths.add(length);
    const markerBytes = 3n + BigInt(length) + utf8Length(end);
    const viewBytes = utf8Length(view);
    if (viewBytes < markerBytes)
      continue;
    const retained = viewBytes - markerBytes;
    for (let slack = 0n; slack <= 6n; slack += 1n) {
      const bytes = retained + slack;
      if (bytes <= USIZE_MAX && bytes % 4n === 0n && truncateMiddleTokens(input, bytes / 4n) === view) {
        return true;
      }
    }
  }
  return false;
}
/** Original f64 * 1.2 conversion followed by Rust's saturating f64-to-usize cast. */
function serializationAllowance(limit: bigint): bigint {
  const adjusted = Math.ceil(Number(limit) * 1.2);
  return !Number.isFinite(adjusted) || adjusted >= Number(USIZE_MAX) ? USIZE_MAX : BigInt(adjusted);
}

export function projectToolOutput(input: string, policy: ToolOutputPolicy | null, hardCap: bigint): string | null {
  if (policy === null)
    return boundedToolOutput(input, hardCap);
  const bytesPerUnit = policy.kind === 'tokens' ? 4n : 1n;
  const inputUnits = (utf8Length(input) + bytesPerUnit - 1n) / bytesPerUnit;
  let retained = serializationAllowance(policy.limit);
  if (retained > inputUnits)
    retained = inputUnits;
  for (;;) {
    const view = policy.kind === 'tokens' ? truncateMiddleTokens(input, retained) : truncateMiddleChars(input, retained);
    const size = utf8Length(view);
    if (size <= hardCap)
      return view;
    const reduction = (size - hardCap + bytesPerUnit - 1n) / bytesPerUnit;
    if (retained < reduction)
      return null;
    retained -= reduction;
  }
}

export function boundedToolOutput(input: string, maxBytes: bigint): string | null {
  if (utf8Length(input) <= maxBytes)
    return input;
  let retained = maxBytes;
  for (;;) {
    const output = truncateMiddleChars(input, retained);
    const size = utf8Length(output);
    if (size <= maxBytes)
      return output;
    const excess = size - maxBytes;
    if (retained < excess)
      return null;
    retained -= excess;
  }
}

export function isBoundedToolOutput(input: string, view: string): boolean {
  if (input === view)
    return true;
  if (isTokenToolOutput(input, view))
    return true;
  for (let slack = 0n; slack <= 8n; slack += 1n) {
    const limit = utf8Length(view) + slack;
    if (limit <= USIZE_MAX && boundedToolOutput(input, limit) === view)
      return true;
  }
  return false;
}

export function boundToolResults(messages: ModelMessage[], maxBytes: bigint): boolean {
  return projectToolResults(messages, null, maxBytes);
}
/** Mutate only the caller-owned slice; each readonly message is replaced in place. */
export function projectToolResults(messages: ModelMessage[], policy: ToolOutputPolicy | null, maxBytes: bigint): boolean {
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message?.kind !== 'toolResult')
      continue;
    const view = projectToolOutput(message.content, policy, maxBytes);
    if (view === null)
      return false;
    messages[index] = { ...message, content: view };
  }
  return true;
}
