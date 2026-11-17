// Original core/notes/agent_rewrite/candidate.rs: pure full-page candidate assembly.
import type {ContextText} from '@research-assistant/agent-core/submission';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {NoteDocumentBlockSerde, type NoteDocument, type NoteDocumentBlock} from '../model.mts';
import {validateDocument} from '../document-validation.mts';
import {jsonValueEqual} from '../sql-values.mts';
import {decodeSource, findMut, previewFrozen, type InlineRewrite} from '../agent-rewrite.mts';
export function candidate(source: ContextText, currentPage: ContextText, edits: readonly InlineRewrite[]): NoteDocument {
  const [frozen, selection] = decodeSource(source), [current, currentAnchor] = decodeSource(currentPage);
  if (currentAnchor.blockId !== null || current.pageId !== frozen.pageId || current.pageRevision !== frozen.pageRevision || current.title !== frozen.title) throw new Error('full page identity or revision changed');
  const document: NoteDocument = {title: null, schemaVersion: 1n, pageId: current.pageId, blocks: structuredClone(current.blocks)};
  try {validateDocument(document);} catch {throw new Error('invalid current page');}
  let selected: readonly NoteDocumentBlock[];
  if (selection.blockId !== null) {const block = findMut(document.blocks, selection.blockId); if (block === undefined) throw new Error('selected block removed'); selected = [block];} else selected = document.blocks;
  const values = (blocks: readonly NoteDocumentBlock[]) => blocks.map(block => writeShape(NoteDocumentBlockSerde.shape, block));
  if (!jsonValueEqual(values(selected), values(frozen.blocks))) throw new Error('selected source changed');
  for (const change of previewFrozen(frozen, edits)) {
    const block = findMut(document.blocks, change.blockId); if (block === undefined) throw new Error('target removed');
    if (!jsonValueEqual(block.content, change.before)) throw new Error('block baseline changed'); Object.assign(block, {content: change.after});
  }
  try {validateDocument(document);} catch {throw new Error('invalid full replacement');} return document;
}
