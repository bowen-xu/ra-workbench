/** Original sidecar preservation and uniquely corresponding inline edit algorithm. */
import { inline } from './render.mts';
import { array, get, object, string } from './shared.mts';
import type { JsonValue } from './shared.mts';
const visible = (item: JsonValue): string => inline([item]);
export function content(before: JsonValue, after: JsonValue): JsonValue {
  if (get(before, 'kind') === get(after, 'kind')) {
    const merged = structuredClone(object(before, 'invalid content mapping'));
    for (const key of ['items', 'rows', 'source', 'assetId', 'displayName', 'mimeType', 'caption', 'targetKind', 'targetId', 'labelSnapshot', 'quoteSnapshot']) delete merged[key];
    for (const [key, value] of Object.entries(object(after, 'invalid candidate content'))) merged[key] = structuredClone(value);
    after = merged;
  }
  if (get(before, 'kind') === 'inline' && get(after, 'kind') === 'inline') {
    const old = array(get(before, 'items'), 'invalid inline mapping'), next = array(get(after, 'items'), 'invalid inline candidate');
    if (Math.max(old.length, next.length) > 2048) throw new Error('inline mapping exceeds 2048 nodes; narrow the patch');
    const used = new Set<number>(), mapped: (number | null)[] = next.map(() => null);
    for (const [index, item] of next.entries()) {
      const text = visible(item), matches = old.flatMap((entry, position) => !used.has(position) && visible(entry) === text ? [position] : []);
      if (get(item, 'type') === 'inlineExtension') {
        const position = matches.includes(index) && old.length === next.length ? index : matches[0];
        if (position !== undefined) { mapped[index] = position; used.add(position); }
        continue;
      }
      const position = matches.includes(index) && old.length === next.length ? index : matches.length === 1 ? matches[0] : null;
      if (position !== null && position !== undefined) { mapped[index] = position; used.add(position); }
    }
    const remaining = old.flatMap((entry, index) => used.has(index) || get(entry, 'type') === 'inlineExtension' ? [] : [index]); let cursor = 0;
    const known = ['type', 'text', 'styles', 'textColor', 'backgroundColor', 'href', 'content', 'source', 'targetKind', 'targetId', 'labelSnapshot'];
    for (const [index, item] of next.entries()) {
      const position = mapped[index];
      if (position !== null && position !== undefined) { next[index] = structuredClone(old[position] ?? null); continue; }
      if (get(item, 'type') === 'inlineExtension') {
        if (!Object.hasOwn(object(item, 'invalid new inline node'), 'opaqueHandle')) {
          throw new Error('opaque inline extensions must be preserved unchanged');
        }
        continue;
      }
      const priorIndex = remaining[cursor++], prior = priorIndex === undefined ? undefined : old[priorIndex];
      if (prior !== undefined && get(prior, 'type') === get(item, 'type')) {
        if (old.length !== next.length && Object.keys(object(prior)).some(key => !known.includes(key))) throw new Error('inline metadata mapping is ambiguous; narrow the patch');
        if (Array.isArray(get(prior, 'content')) && Array.isArray(get(item, 'content'))) {
          const nested = content({ kind: 'inline', items: get(prior, 'content') ?? null }, { kind: 'inline', items: get(item, 'content') ?? null });
          object(item).content = get(nested, 'items') ?? null;
        }
        const merged = structuredClone(object(prior, 'invalid old inline node'));
        for (const key of known.filter(key => key !== 'type')) delete merged[key];
        for (const [key, value] of Object.entries(object(item, 'invalid new inline node'))) merged[key] = structuredClone(value);
        next[index] = merged;
      }
    }
  } else if (get(before, 'kind') === 'table' && get(after, 'kind') === 'table') {
    const old = array(get(before, 'rows'), 'invalid old table'), next = array(get(after, 'rows'), 'invalid new table');
    if (old.length === next.length) for (const [index, oldRow] of old.entries()) {
      const prior = array(oldRow, 'invalid row'), row = array(next[index], 'invalid row');
      if (prior.length === row.length) for (const [column, oldCell] of prior.entries()) row[column] = content(oldCell, row[column] ?? null);
    }
  }
  return after;
}
