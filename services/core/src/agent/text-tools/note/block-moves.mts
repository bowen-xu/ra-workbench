// Recover exact complete-block moves across the original atomic note group.
import type { PendingNote } from './storage.mts';
import type { NoteDocumentBlock } from '../../../notes/model.mts';
import { renderBlock } from '../../../notes/text-view/index.mts';

function collect(blocks: readonly NoteDocumentBlock[], output: Map<string, NoteDocumentBlock>) {
  for (const block of blocks) {
    output.set(block.id, structuredClone(block));
    collect(block.children, output);
  }
}

export function resolve(group: PendingNote[]) {
  const before = new Map<string, NoteDocumentBlock>();
  const after = new Map<string, NoteDocumentBlock>();
  for (const note of group) {
    if (note.baseline)
      collect(note.baseline.document.blocks, before);
    if (note.candidate)
      collect(note.candidate.document.blocks, after);
  }
  const removed = new Map<string, NoteDocumentBlock[]>();
  const additions = new Map<string, number>();
  for (const [id, block] of [...before].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    if (!after.has(id) && block.type !== 'childPage') {
      const text = renderBlock(block);
      removed.set(text, [...(removed.get(text) ?? []), block]);
    }
  }
  for (const [id, block] of after) {
    if (!before.has(id)) {
      const text = renderBlock(block);
      additions.set(text, (additions.get(text) ?? 0) + 1);
    }
  }
  const moved = new Set<string>();
  function visit(blocks: NoteDocumentBlock[]) {
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index]!;
      if (!before.has(block.id)) {
        const text = renderBlock(block), matches = removed.get(text);
        if (matches) {
          if (matches.length !== 1 || additions.get(text) !== 1) {
            throw new Error('complete block move is ambiguous; narrow the patch');
          }
          const original = matches[0]!;
          if (moved.has(original.id))
            throw new Error('duplicate block move');
          moved.add(original.id);
          blocks[index] = structuredClone(original);
          continue;
        }
        if (block.type === 'unsupported') {
          throw new Error('invented or copied opaque placeholder; move it with its original deletion');
        }
      }
      visit(block.children as NoteDocumentBlock[]);
    }
  }
  for (const note of group) {
    if (note.candidate)
      visit(note.candidate.document.blocks as NoteDocumentBlock[]);
  }
  const ids = new Set<string>();
  function unique(blocks: readonly NoteDocumentBlock[]) {
    for (const block of blocks) {
      if (ids.has(block.id)) {
        throw new Error('block identity appears in multiple candidates; refuse an ambiguous move');
      }
      ids.add(block.id);
      unique(block.children);
    }
  }
  for (const note of group) {
    if (note.candidate)
      unique(note.candidate.document.blocks);
  }
}
