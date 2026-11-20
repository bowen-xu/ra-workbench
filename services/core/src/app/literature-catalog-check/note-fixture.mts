import type {NoteDocument} from '@research-assistant/workbench-backend-sdk/note-document';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

/** Original fixture edits its owned first block; shared SDK observations stay readonly. */
export function withFirstBlockContent(document: NoteDocument, content: JsonValue): NoteDocument {
  const [first, ...rest] = document.blocks;
  if (first === undefined) throw new Error('Core-created fixture note has no initial block');
  return {...document, blocks: [{...first, content}, ...rest]};
}
