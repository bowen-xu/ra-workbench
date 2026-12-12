// Display is computed from the prepared edit, never from a subsequent mutable read.
import { decodeJsonValue, encodeCanonicalJsonValue, encodePrettyJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { TextChange, TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import { object, field, requireObject } from './json.mts';

const lines = (text: string) => {
  if (text === '')
    return [];
  const parts = text.split('\n');
  if (parts.at(-1) === '')
    parts.pop();
  return parts.map(line => line.endsWith('\r') ? line.slice(0, -1) : line);
};
const bytes = (value: JsonValue) => encodeCanonicalJsonValue(value).length;

export function preview(change: TextChange): JsonValue {
  const before = change.before?.text.replaceAll('\r\n', '\n') ?? '';
  const after = change.after?.replaceAll('\r\n', '\n') ?? '';
  const hunks: JsonValue[] = [];
  if (change.before === null || change.after === null) {
    const text = change.before === null ? after : before;
    const marker = change.before === null ? '+' : '-';
    hunks.push({
      oldStart: 1n,
      newStart: 1n,
      lines: lines(text).map(line => marker + line),
    });
  } else {
    const source = Buffer.from(before);
    let delta = 0;
    for (let index = 0; index < change.edits.length; index++) {
      const edit = change.edits[index]!;
      const startAt = Number(edit.start);
      const endAt = Number(edit.end);
      const previous = Number(change.edits[index - 1]?.end ?? 0);
      const next = Number(change.edits[index + 1]?.start ?? source.length);
      const preceding: number[] = [];
      const following: number[] = [];
      for (let at = 0; at < startAt; at++)
        if (source[at] === 10)
          preceding.push(at);
      for (let at = endAt; at < source.length; at++)
        if (source[at] === 10)
          following.push(at);
      const start = Math.max((preceding.at(-4) ?? -1) + 1, previous);
      const end = Math.min(following[2] === undefined ? source.length : following[2] + 1, next);
      const oldStart = 1 + source.subarray(0, start).filter(byte => byte === 10).length;
      const removed = source.subarray(startAt, endAt).toString('utf8');
      const rows = [
        ...lines(source.subarray(start, startAt).toString('utf8')).map(line => ' ' + line),
        ...lines(removed).map(line => '-' + line),
        ...lines(edit.replacement).map(line => '+' + line),
        ...lines(source.subarray(endAt, end).toString('utf8')).map(line => ' ' + line),
      ];
      hunks.push({
        oldStart: BigInt(oldStart),
        newStart: BigInt(Math.max(0, oldStart + delta)),
        lines: rows,
      });
      delta += lines(edit.replacement).length - lines(removed).length;
    }
  }
  const value: Record<string, JsonValue> = {
    path: change.path,
    name: change.before?.name ?? null,
    hunks,
  };
  const rowCount = hunks.reduce<number>((count, hunk) => {
    const rows = field(hunk, 'lines');
    return count + (Array.isArray(rows) ? rows.length : 0);
  }, 0);
  if (bytes(value) > 48000 || rowCount > 600) {
    value.hunks = [];
    value.omitted = true;
  }
  return value;
}

export function savedStructured(path: string, name: string, before: JsonValue | null, after: JsonValue | null): JsonValue {
  const value: Record<string, JsonValue> = {
    path,
    name,
    comparison: 'saved',
    beforeSaved: before,
    afterSaved: after,
  };
  let rows = 0;
  for (const content of [before, after]) {
    if (content !== null) {
      try {
        rows += lines(new TextDecoder().decode(encodePrettyJsonValue(content))).length;
      } catch {
        rows += Number.MAX_SAFE_INTEGER / 2;
      }
    }
  }
  if (bytes(value) > 48000 || rows > 600) {
    delete value.beforeSaved;
    delete value.afterSaved;
    value.omitted = true;
  }
  return value;
}

export function applied(previews: readonly JsonValue[], results: readonly TargetResult[]): JsonValue[] {
  const clone = (value: JsonValue) => decodeJsonValue(encodeCanonicalJsonValue(value));
  const chosen = previews.filter(preview => results.some(result => result.status === 'applied' && field(preview, 'path') === result.path)).map(clone);
  for (const result of results.filter(result => result.status === 'applied')) {
    try {
      const feedback = decodeJsonValue(Buffer.from(result.message));
      const saved = field(feedback, 'savedDiff');
      if (saved !== undefined && field(saved, 'comparison') === 'saved' && field(saved, 'path') === result.path) {
        const index = chosen.findIndex(value => field(value, 'path') === result.path);
        if (index < 0) {
          chosen.push(clone(saved));
        } else {
          chosen[index] = clone(saved);
        }
      }
    } catch { }
  }
  let used = 0;
  return chosen.map(preview => {
    const value = requireObject(clone(preview));
    if (used + bytes(value) > 128000) {
      value.hunks = [];
      delete value.beforeSaved;
      delete value.afterSaved;
      value.omitted = true;
    }
    used += bytes(value);
    return value;
  });
}
