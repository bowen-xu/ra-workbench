import { knownBlock } from '../document-validation.mts';
import { parse } from './parse.mts';
import { renderBlock } from './render.mts';
import { content } from './inline-mapping.mts';
import { array, equal, get, object, validateCandidate } from './shared.mts';
import type { MutableBlock, NoteDocument, NoteDocumentBlock } from './shared.mts';

export function candidate(before: NoteDocument, source: string): readonly [string, NoteDocument] {
  const [title, after] = parse(before.pageId, source); reconcile(before.blocks, after.blocks); validateCandidate(after, before); return [title, after];
}
function rejectOpaque(blocks: readonly MutableBlock[]): void {
  for (const block of blocks) {
    if (block.type === 'unsupported') throw new Error('opaque blocks must be preserved unchanged');
    rejectOpaque(block.children);
  }
}
export function reconcile(before: readonly NoteDocumentBlock[], after: MutableBlock[]): void {
  const original = before.map(renderBlock), rendered = after.map(renderBlock);
  const singlePositionEdit = original.length === rendered.length && original.filter((value, index) => value !== rendered[index]).length === 1;
  if (!equal(original, rendered) && !singlePositionEdit && original.some(value => original.filter(other => other === value).length > 1)) throw new Error('repeated blocks in the affected range have ambiguous identity; narrow the patch');
  const used = new Set<number>(), mapped: (number | null)[] = after.map(() => null);
  for (const [index, value] of rendered.entries()) if (original[index] === value) { mapped[index] = index; used.add(index); }
  for (const [index, value] of rendered.entries()) {
    if (mapped[index] !== null) continue;
    const matches = original.flatMap((text, position) => !used.has(position) && text === value ? [position] : []);
    if (matches.length > 1) throw new Error('block identity is ambiguous; use a smaller patch');
    if (matches[0] !== undefined) { mapped[index] = matches[0]; used.add(matches[0]); }
  }
  const remaining = before.flatMap((_, position) => used.has(position) ? [] : [position]); let cursor = 0;
  for (const [index, block] of after.entries()) {
    const position = mapped[index] ?? remaining[cursor++];
    if (position === undefined) { rejectOpaque([block]); continue; }
    const prior = before[position]; if (!prior) { rejectOpaque([block]); continue; }
    if (original[position] === rendered[index]) { after[index] = structuredClone(prior) as MutableBlock; continue; }
    if (block.type === 'unsupported') throw new Error('opaque blocks must be preserved unchanged');
    if (prior.type === 'unsupported' || !knownBlock(prior.type)) { rejectOpaque(block.children); continue; }
    block.id = prior.id; const props = structuredClone(object(prior.props, 'invalid prior props'));
    for (const key of ['textAlignment', 'textColor', 'backgroundColor']) delete props[key];
    if (prior.type === 'heading' || block.type === 'heading') delete props.isToggleable;
    if (block.type !== prior.type) for (const key of ['level', 'checked', 'language']) delete props[key];
    for (const [key, value] of Object.entries(object(block.props, 'invalid block props'))) props[key] = structuredClone(value);
    block.props = props; reconcile(prior.children, block.children);
    if (block.type === prior.type) {
      const items = get(prior.content, 'items');
      if (prior.type === 'codeBlock' && Array.isArray(items) && items.some(item => !Array.isArray(get(item, 'styles')) || array(get(item, 'styles')).length > 0 || get(item, 'textColor') !== undefined || get(item, 'backgroundColor') !== undefined)) throw new Error('styled code cannot be edited losslessly through a code fence');
      block.content = content(prior.content, block.content);
    }
  }
}
