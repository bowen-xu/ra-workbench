// A selected-block view never increases the original host's authorization ceiling.
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { NoteDocument, NoteDocumentBlock } from '../../../notes/model.mts';
import type { NoteSessionTargetObservation } from '../../../notes/linked-source-questions.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { NoteTargetObservations } from '../../context-session/note-target-questions.mts';
import { NoteBackend, address } from '../note.mts';
import { pending, type PendingNote, type StoredNote } from './storage.mts';
import * as resourceTools from '../../context-session/resource-tools.mts';
import { Resource } from '../../note-submission/source.mts';
import { TEXT_SQL } from '../original-sql.mts';
import { field } from '../json.mts';

const uuid = defineSerde<string>({ kind: 'uuid' });

export async function creationSource(backend: NoteBackend, db: Connection, note: PendingNote) {
  const parent = note.candidate?.parentId;
  if (parent !== null && parent !== undefined)
    return parent;
  if (note.originalPath.startsWith('source://')) {
    return (await backend.location(db, note.originalPath, null))[1];
  }
  const source = address(note.originalPath)[0];
  if (source === null)
    throw new Error('new note has no authorized creation source');
  return source;
}

export async function authorizedCreation(backend: NoteBackend, db: Connection, page: string) {
  const created = (await pending(db, backend.record.conversation_id)).find(note => note.baseline === null && note.candidate?.pageId === page);
  if (!created)
    return false;
  const source = await creationSource(backend, db, created);
  return selected(backend.record, source) === null && (await authorized(db, backend.record, source, true, backend.noteTargets) || await resourceTools.noteAccess(backend.store, backend.record, db, source, true, backend.scope, backend.inventories, backend.labels, backend.ownership));
}

function anchor(raw: string | null): JsonValue | null {
  try {
    return raw === null ? null : decodeJsonValue(Buffer.from(raw));
  } catch {
    return null;
  }
}
const number = (value: JsonValue | undefined) => typeof value === 'number' || typeof value === 'bigint';

export function selected(record: SubmissionRecord, page: string): string | null {
  for (const source of record.input.context) {
    const value = anchor(source.anchor);
    if (field(value, 'pageId') === page && number(field(value, 'textViewVersion'))) {
      const id = field(value, 'blockId');
      if (typeof id === 'string')
        return id;
    }
  }
  return null;
}

function bindingObservation(resource: Resource, noteTargets?: NoteTargetObservations): NoteSessionTargetObservation | undefined | null {
  if (noteTargets === undefined)
    return undefined;
  if (resource.kind === 'reading') {
    if (!noteTargets.blockPages?.has(resource.id()))
      return undefined;
    const pageId = noteTargets.blockPages.get(resource.id());
    if (pageId instanceof globalThis.Error)
      return null;
    return {
      kind: 'reading',
      record: pageId === null || pageId === undefined ? null : {
        pageId,
        noteType: '',
        raw: {},
      },
    };
  }
  if (!noteTargets.sourcedPages?.has(resource.id()))
    return undefined;
  const isSourced = noteTargets.sourcedPages.get(resource.id());
  if (isSourced instanceof globalThis.Error || isSourced === undefined)
    return null;
  return { kind: 'page', isSourced };
}

export async function authorized(db: Connection, record: SubmissionRecord, page: string, write: boolean, noteTargets?: NoteTargetObservations) {
  for (const source of record.input.context) {
    const value = anchor(source.anchor);
    if (field(value, 'pageId') !== page || !number(field(value, 'textViewVersion')) || write && field(value, 'contextAccess') === 'readOnly') {
      continue;
    }
    let id;
    try {
      id = uuid.decode(Buffer.from('"' + (typeof field(value, 'readingNoteId') === 'string' ? source.resourceId : page) + '"'));
    } catch {
      throw new Error('invalid note binding');
    }
    const resource = typeof field(value, 'readingNoteId') === 'string' ? Resource.Reading(id) : Resource.Page(id);
    const observed = bindingObservation(resource, noteTargets);
    if (observed === null)
      continue;
    try {
      await resource.checkBinding(db, record.conversation_id, observed);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function restorable(db: Connection, record: SubmissionRecord, page: string) {
  for (const source of record.input.context) {
    const value = anchor(source.anchor);
    if (field(value, 'pageId') !== page || !number(field(value, 'textViewVersion')) || field(value, 'contextAccess') === 'readOnly') {
      continue;
    }
    const reading = typeof field(value, 'readingNoteId') === 'string';
    const row = await db.get(TEXT_SQL['note/scope.rs:restorable'][0], [record.conversation_id, reading ? 'readingNote' : 'note', reading ? source.resourceId : page]);
    if (row && Boolean(Object.values(row)[0]))
      return true;
  }
  return false;
}

function find(blocks: readonly NoteDocumentBlock[], id: string): NoteDocumentBlock | null {
  for (const block of blocks) {
    if (block.id === id)
      return block;
    const found = find(block.children, id);
    if (found)
      return found;
  }
  return null;
}

export function view(record: SubmissionRecord, note: StoredNote): NoteDocument {
  const id = selected(record, note.pageId);
  if (id !== null) {
    const block = find(note.document.blocks, id);
    if (!block)
      throw new Error('selected block changed; refresh the context');
    return { ...structuredClone(note.document), blocks: [structuredClone(block)] };
  }
  return structuredClone(note.document);
}

export function merge(record: SubmissionRecord, note: StoredNote, title: string, edited: NoteDocument) {
  const id = selected(record, note.pageId);
  if (id === null)
    return edited;
  if (title !== note.title) {
    throw new Error('a selected-block view cannot change the page title');
  }
  const document = structuredClone(note.document);
  function replace(blocks: NoteDocumentBlock[]): boolean {
    const index = blocks.findIndex(block => block.id === id);
    if (index >= 0) {
      blocks.splice(index, 1, ...edited.blocks);
      edited = { ...edited, blocks: [] };
      return true;
    }
    return blocks.some(block => replace(block.children as NoteDocumentBlock[]));
  }
  if (!replace(document.blocks as NoteDocumentBlock[])) {
    throw new Error('selected block changed; refresh context');
  }
  return document;
}

export function retainsScope(original: SubmissionRecord, latest: SubmissionRecord, page: string) {
  const selection = selected(latest, page);
  if (selection !== null && selected(original, page) !== selection) {
    throw new Error('current selected-block authorization differs; regenerate the proposal');
  }
}
