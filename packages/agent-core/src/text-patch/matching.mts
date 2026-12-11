// Original exact, ambiguity-rejecting Codex chunk adaptation, Workbench c54f796.
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { compareRustStrings, utf8Length } from '../primitives.mts';
import type { UpdateFileChunk } from './parser.mts';

export type { TextEdit } from './matching.wire.mts';
export { TextEditSerde } from './matching.wire.mts';
import type { TextEdit } from './matching.wire.mts';

export class PatchConflict extends Error {
  readonly kind: 'Missing' | 'MissingContext' | 'Ambiguous' | 'Budget';
  readonly chunk: bigint | null;
  readonly context: string | null;
  constructor(kind: 'Missing' | 'MissingContext' | 'Ambiguous' | 'Budget', chunk: bigint | null = null, context: string | null = null) {
    const message = kind === 'Missing' ? 'expected context was not found; re-read the target'
      : kind === 'MissingContext' ? `补丁块 ${chunk} 的原文上下文未匹配：${context}。请先检查这些行是否本应是新增（+）或删除（-）的补丁行，是否漏写前缀；若确实是用于匹配的原文，请重新读取目标文件，核对是否已被其他操作修改，再修正补丁。`
        : kind === 'Ambiguous' ? 'multiple locations match; add distinguishing context' : 'patch has too many chunks';
    super(message);
    this.name = 'PatchConflict';
    this.kind = kind;
    this.chunk = chunk;
    this.context = context;
  }
}
type Replacement = [start: number, count: number, replacement: string[]];

interface State {
  cursor: number;
  replacements: Replacement[];
}

function matches(lines: readonly string[], pattern: readonly string[], from: number, eof: boolean): number[] {
  if (pattern.length > lines.length)
    return [];
  const result: number[] = [];
  for (let position = from; position <= lines.length - pattern.length; position++) {
    if ((!eof || position + pattern.length === lines.length) && pattern.every((line, index) => line === lines[position + index])) {
      result.push(position);
    }
  }
  return result;
}

function compareReplacements(left: readonly Replacement[], right: readonly Replacement[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const a = left[index], b = right[index];
    if (a === undefined || b === undefined)
      break;
    if (a[0] !== b[0])
      return a[0] - b[0];
    if (a[1] !== b[1])
      return a[1] - b[1];
    for (let line = 0; line < Math.min(a[2].length, b[2].length); line++) {
      const x = a[2][line], y = b[2][line];
      if (x !== undefined && y !== undefined) {
        const difference = compareRustStrings(x, y);
        if (difference !== 0)
          return difference;
      }
    }
    if (a[2].length !== b[2].length)
      return a[2].length - b[2].length;
  }
  return left.length - right.length;
}

export function replaceChunks(original: string, chunks: readonly UpdateFileChunk[]): string {
  return replaceWithEdits(original, chunks)[0];
}

export function replaceWithEdits(original: string, chunks: readonly UpdateFileChunk[]): [string, TextEdit[]] {
  if (chunks.length === 0)
    return [original, []];
  if (chunks.length > 256)
    throw new PatchConflict('Budget');
  const normalized = original.replaceAll('\r\n', '\n');
  const lines = normalized.split('\n');
  if (lines.at(-1) === '')
    lines.pop();
  let states: State[] = [{ cursor: 0, replacements: [] }];
  for (const [chunkIndex, chunk] of chunks.entries()) {
    const next = new Map<string, State>();
    const insert = (state: State): void => {
      next.set(JSON.stringify([state.cursor, state.replacements]), state);
    };
    for (const state of states) {
      const starts = chunk.changeContext === null ? [state.cursor] : matches(lines, [chunk.changeContext], state.cursor, false).map(index => index + 1);
      for (const start of starts) {
        if (chunk.oldLines.length === 0 && chunk.newLines.length === 0) {
          insert({ cursor: start, replacements: structuredClone(state.replacements) });
          continue;
        }
        const pattern = chunk.oldLines, replacement = chunk.newLines;
        const positions = pattern.length === 0 ? [chunk.changeContext !== null ? start : lines.length] : matches(lines, pattern, start, chunk.isEndOfFile);
        for (const position of positions) {
          const replacements = structuredClone(state.replacements);
          replacements.push([position, pattern.length, [...replacement]]);
          insert({ cursor: position + pattern.length, replacements });
          if (next.size > 256)
            throw new PatchConflict('Ambiguous');
        }
      }
    }
    if (next.size === 0) {
      const context = [...(chunk.changeContext === null ? [] : [chunk.changeContext]), ...chunk.oldLines].slice(0, 3).map(line => {
        const encoded = new TextDecoder().decode(encodeJsonValue(line));
        const characters = [...encoded];
        const preview = characters.slice(0, 200).join('');
        return characters.length > 200 ? `${preview}…（已截断，原行 ${[...line].length} 字符）` : preview;
      }).join(' / ');
      throw new PatchConflict('MissingContext', BigInt(chunkIndex + 1), context);
    }
    states = [...next.values()].sort((left, right) => left.cursor - right.cursor || compareReplacements(left.replacements, right.replacements));
  }
  const unique = new Map(states.map(state => [JSON.stringify(state.replacements), state.replacements]));
  if (unique.size !== 1)
    throw new PatchConflict('Ambiguous');
  const replacements = unique.values().next().value;
  if (replacements === undefined)
    throw new PatchConflict('Missing');
  const offsets = [0n];
  let offset = 0n;
  for (const line of lines) {
    offset += utf8Length(line) + 1n;
    offsets.push(offset);
  }
  const edits: TextEdit[] = [];
  const normalizedBytes = utf8Length(normalized);
  const getOffset = (index: number): bigint => {
    const value = offsets[index];
    if (value === undefined)
      throw new RangeError('patch line offset');
    return value < normalizedBytes ? value : normalizedBytes;
  };
  for (const [start, count, replacement] of replacements) {
    const old = lines.slice(start, start + count);
    let prefix = 0;
    while (prefix < Math.min(old.length, replacement.length) && old[prefix] === replacement[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (suffix < Math.min(old.length - prefix, replacement.length - prefix) && old[old.length - suffix - 1] === replacement[replacement.length - suffix - 1]) {
      suffix++;
    }
    const added = replacement.slice(prefix, replacement.length - suffix);
    if (prefix + suffix === count && added.length === 0)
      continue;
    edits.push({
      start: getOffset(start + prefix),
      end: getOffset(start + count - suffix),
      replacement: added.length === 0 ? '' : `${added.join('\n')}\n`,
    });
  }
  for (const [start, count, replacement] of [...replacements].reverse()) {
    lines.splice(start, count, ...replacement);
  }
  if (edits.length === 0)
    return [original, edits];
  let output = lines.join('\n');
  if (!output.endsWith('\n'))
    output += '\n';
  return [output, edits];
}
