// Original core/notes/document_analysis.rs, Workbench c54f796.
import {note_document} from '@research-assistant/workbench-backend-sdk';
import type {NoteTextProjection} from '@research-assistant/note-query';
import type {NoteDocument} from './model.mts';
import {knownBlock, validateDocumentWithExternalAssets} from './document-validation.mts';
import {documentText} from './catalog/text-projection.mts';

/** Source-scoped asset identities remain the domain's finite validation responsibility. */
export function analyzeWithExternalAssets(document: NoteDocument, textRuntime: NoteTextProjection): note_document.NoteDocumentAnalysis {
  const known = new Set<string>(), pending = [...document.blocks];
  while (pending.length > 0) {
    const block = pending.pop();
    if (block === undefined) break;
    if (knownBlock(block.type)) known.add(block.type);
    pending.push(...block.children);
  }
  const knownBlockTypes = [...known].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  try {validateDocumentWithExternalAssets(document);}
  catch (cause) {return {document, knownBlockTypes, result: {kind: 'invalid', cause: cause instanceof Error ? cause.message : String(cause)}};}
  const text = documentText(document);
  return {document, knownBlockTypes, result: {kind: 'ready', text, foldedText: textRuntime.fold(text)}};
}
