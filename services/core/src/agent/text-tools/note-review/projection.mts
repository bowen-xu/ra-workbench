// Preserve original application sidecars and reject mutations to opaque future blocks.
import { NoteDocumentBlockSerde, type NoteDocument, type NoteDocumentBlock } from '../../../notes/model.mts';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { knownBlock, validatePreserving } from '../../../notes/document-validation.mts';
import { content as preserveInlineContent } from '../../../notes/text-view/inline-mapping.mts';
import { object, sameJson } from '../json.mts';

export function preserve(before: NoteDocument, input: NoteDocument): NoteDocument {
  if (input.pageId !== before.pageId || input.schemaVersion !== before.schemaVersion) {
    throw new Error('editor document identity or schema changed');
  }
  const found = new Map<string, NoteDocumentBlock>();
  function index(blocks: readonly NoteDocumentBlock[]): void {
    for (const block of blocks) {
      found.set(block.id, block);
      index(block.children);
    }
  }
  function overlay(blocks: readonly NoteDocumentBlock[]): NoteDocumentBlock[] {
    return blocks.map(block => {
      const prior = found.get(block.id);
      let edited = structuredClone(block);
      if (prior !== undefined) {
        if (!knownBlock(prior.type)) {
          if (!sameJson(decodeJsonValue(NoteDocumentBlockSerde.encode(block)), decodeJsonValue(NoteDocumentBlockSerde.encode(prior)))) {
            throw new Error('future blocks must remain verbatim; preserve editor input');
          }
        } else {
          const previous = object(prior.props), current = object(block.props);
          if (previous === null)
            throw new Error('invalid prior block props');
          if (current === null)
            throw new Error('invalid editor block props');
          const props = { ...previous };
          if (prior.type !== block.type) {
            for (const key of ['level', 'checked', 'language'])
              delete props[key];
          }
          for (const [key, value] of Object.entries(current)) {
            const default_ = key === 'textAlignment' ? 'left' : ['textColor', 'backgroundColor'].includes(key) ? 'default' : null;
            if (!Object.hasOwn(previous, key) && default_ !== null && value === default_) {
              continue;
            }
            props[key] = structuredClone(value);
          }
          edited = { ...edited, props };
          if (block.type === prior.type) {
            edited = { ...edited, content: preserveInlineContent(prior.content, edited.content) };
          }
        }
      }
      return { ...edited, children: overlay(edited.children) };
    });
  }
  index(before.blocks);
  const edited = { ...structuredClone(input), blocks: overlay(input.blocks) };
  validatePreserving(edited, before);
  return edited;
}
