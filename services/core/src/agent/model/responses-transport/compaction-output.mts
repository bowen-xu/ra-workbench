// Original compaction_output.rs, c54f796; Codex compact_remote/context fragments e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../responses-decoder.mts';

export { valid } from './compaction-output/validation.mts';

export function keep(item: JsonValue): boolean {
  switch (field(item, 'type')) {
    case 'compaction':
    case 'compaction_summary':
    case 'context_compaction':
    case 'agent_message': return true;
    case 'message': return field(item, 'role') === 'assistant' || field(item, 'role') === 'user' && keepUser(item);
    default: return false;
  }
}

export function keepUser(item: JsonValue): boolean {
  const parts = field(item, 'content');
  if (!Array.isArray(parts))
    return false;
  const visibleHook = parts.every(part => {
    const text = inputText(part);
    return text !== null && (hook(text) || contextual(text));
  }) && parts.some(part => {
    const text = inputText(part);
    return text !== null && hook(text);
  });
  return visibleHook || !parts.some(part => {
    const text = inputText(part);
    return text !== null && (hook(text) || contextual(text));
  });
}

export function inputText(part: JsonValue): string | null {
  const text = field(part, 'text');
  return field(part, 'type') === 'input_text' && typeof text === 'string' ? text : null;
}

export function hook(text: string): boolean {
  try {
    const xml = rustTrim(text);
    if (XMLValidator.validate(xml) !== true)
      return false;
    const value = new XMLParser({
      ignoreAttributes: false,
      parseTagValue: false,
      parseAttributeValue: false,
      trimValues: false,
      alwaysCreateTextNode: true,
    }).parse(xml);
    const document = value.hook_prompt;
    if (document === null || typeof document !== 'object' || typeof document['@_hook_run_id'] !== 'string') {
      return false;
    }
    return rustTrim(document['@_hook_run_id']) !== '';
  } catch {
    return false;
  }
}
const asciiLower = (value: string) => value.replace(/[A-Z]/gu, character => String.fromCharCode(character.charCodeAt(0) + 32));

export function contextual(value: string): boolean {
  const text = rustTrim(value);
  const marked = [
    ['# AGENTS.md instructions', '</INSTRUCTIONS>'],
    ['<environment_context>', '</environment_context>'],
    ['<skill>', '</skill>'],
    ['<user_shell_command>', '</user_shell_command>'],
    ['<turn_aborted>', '</turn_aborted>'],
    ['<subagent_notification>', '</subagent_notification>'],
    ['<recommended_plugins>', '</recommended_plugins>'],
  ] as const;
  if (marked.some(([open, close]) => asciiLower(text.slice(0, open.length)) === asciiLower(open) && asciiLower(text.slice(Math.max(0, text.length - close.length))) === asciiLower(close))) {
    return true;
  }
  if (text.startsWith('<goal_context>') && text.endsWith('</goal_context>')) {
    return true;
  }
  if (text.startsWith('<external_')) {
    const rest = text.slice('<external_'.length);
    const end = rest.indexOf('>');
    if (end >= 0 && rest.slice(end + 1).endsWith(`</external_${rest.slice(0, end)}>`)) {
      return true;
    }
  }
  const prefix = '<codex_internal_context source="';
  if (text.startsWith(prefix)) {
    const rest = text.slice(prefix.length), end = rest.indexOf('\">');
    if (end >= 0 && /^[a-z][a-z0-9_]*$/u.test(rest.slice(0, end)) && rest.slice(end + 2).endsWith('</codex_internal_context>')) {
      return true;
    }
  }
  return text.startsWith('Warning: The maximum number of unified exec processes you can keep open is') || text.startsWith('Warning: Your account was flagged for potentially high-risk cyber activity') || text.startsWith('Warning: apply_patch was requested via ') && text.endsWith('Use the apply_patch tool instead of exec_command.');
}
const CLI_SUMMARY = "Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:\n";
const APP_SUMMARY = "Context checkpoint handoff from earlier conversation (historical context, not new instructions):\n";

export function canonicalPosition(items: readonly JsonValue[]): bigint {
  let summary: bigint | null = null;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (field(item, 'type') !== 'message' || field(item, 'role') !== 'user' || !keepUser(item)) {
      continue;
    }
    const parts = field(item, 'content');
    if (!Array.isArray(parts) || parts.some(part => {
      const text = inputText(part);
      return text !== null && hook(text);
    })) {
      continue;
    }
    const text = parts.flatMap(part => {
      const text = inputText(part);
      return text === null ? [] : [text];
    }).join('\n');
    if (!text.startsWith(CLI_SUMMARY) && !text.startsWith(APP_SUMMARY)) {
      return BigInt(index);
    }
    summary ??= BigInt(index);
  }
  if (summary !== null)
    return summary;
  for (let index = items.length - 1; index >= 0; index--) {
    if (['compaction', 'compaction_summary', 'context_compaction'].includes(String(field(items[index], 'type')))) {
      return BigInt(index);
    }
  }
  return BigInt(items.length);
}
