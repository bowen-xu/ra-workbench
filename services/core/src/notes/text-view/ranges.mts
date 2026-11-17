/** Exact original UTF-8 TextEdit mapping, never whole-page identity guessing. */
import type { TextEdit } from '@research-assistant/agent-core/text-patch';
import { parse, parseBlocks } from './parse.mts';
import { reconcile } from './reconcile.mts';
import { render, renderBlock } from './render.mts';
import { equal, validateCandidate } from './shared.mts';
import type { NoteDocument } from './shared.mts';

function mapped(offset: number, edits: readonly TextEdit[], end: boolean): number {
  let shift = 0n; const target = BigInt(offset);
  for (const edit of edits) {
    if (edit.end < target || edit.end === target && (end || edit.start !== edit.end)) shift += BigInt(Buffer.byteLength(edit.replacement)) - (edit.end - edit.start);
    else if (edit.start < target) throw new Error('block boundary was removed; widen the patch context');
  }
  const result = target + shift;
  if (result < 0n || result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid patch range'); return Number(result);
}
export function candidate(before: NoteDocument, title: string, original: string, source: string, edits: readonly TextEdit[]): readonly [string, NoteDocument] {
  if (render(before, title) !== original) throw new Error('note mapping snapshot changed; re-read');
  const [nextTitle, parsed] = parse(before.pageId, source);
  if (!before.blocks.length) return [nextTitle, parsed];
  const originalBytes = Buffer.from(original), sourceBytes = Buffer.from(source), header = originalBytes.indexOf('\n---\n');
  if (header < 0) throw new Error('invalid mapping header');
  const body = header + 6, spans: { start: number; end: number }[] = []; let cursor = body;
  for (const block of before.blocks) { const end = Math.min(cursor + Buffer.byteLength(renderBlock(block)) + 2, originalBytes.length); spans.push({ start: cursor, end }); cursor = end; }
  const bodyEdits = edits.filter(edit => edit.end >= BigInt(body)); if (!bodyEdits.length) return [nextTitle, structuredClone(before)];
  if (bodyEdits.some(edit => edit.start < BigInt(body))) throw new Error('edit title and body in separate patch chunks');
  const affected = spans.flatMap((span, index) => bodyEdits.some(edit => edit.start <= BigInt(span.end) && edit.end >= BigInt(span.start)) ? [index] : []);
  const first = affected[0], last = affected.at(-1); if (first === undefined || last === undefined) throw new Error('patch range is outside the note body');
  const firstSpan = spans[first], lastSpan = spans[last]; if (!firstSpan || !lastSpan) throw new Error('invalid note mapping range');
  const start = Math.min(mapped(firstSpan.start, edits, false), sourceBytes.length), end = Math.min(mapped(lastSpan.end, edits, true), sourceBytes.length);
  let fragment: string;
  try { if (start > end) throw new Error('range'); fragment = new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes.subarray(start, end)); }
  catch { throw new Error('invalid note mapping range'); }
  const changed = parseBlocks(fragment, 0); reconcile(before.blocks.slice(first, last + 1), changed);
  const candidate: NoteDocument = { ...structuredClone(before), blocks: [...structuredClone(before.blocks.slice(0, first)), ...changed, ...structuredClone(before.blocks.slice(last + 1))] };
  if (!equal(candidate.blocks.map(renderBlock), parsed.blocks.map(renderBlock))) throw new Error('patch changed block boundaries outside its mapped range; expand the patch');
  validateCandidate(candidate, before); return [nextTitle, candidate];
}
