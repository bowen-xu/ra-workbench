// Related hierarchy, entrance and lifecycle effects remain one authorized and undoable group.
import { randomUUID } from 'node:crypto';
import { NoteDocumentSerde, type NoteDocumentBlock } from '../../../notes/model.mts';
import * as hbs from '../../../notes/hbs.mts';
import * as pageEntries from '../../../notes/page-entry-lifecycle.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { NoteBackend } from '../note.mts';
import { canonical, load, type PendingNote } from './storage.mts';
import * as noteReview from '../note-review/index.mts';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, object } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

const id = (note: PendingNote): string => {
  const page = note.candidate ?? note.baseline;
  if (page === null)
    throw new Error('missing note identity');
  return page.pageId;
};

function member(group: readonly PendingNote[], index: number): PendingNote {
  const note = group[index];
  if (note === undefined)
    throw new Error('missing related note');
  return note;
}

function replaceBlocks(note: PendingNote, blocks: readonly NoteDocumentBlock[]): void {
  const page = note.candidate;
  if (page === null)
    throw new Error('related page is proposed for deletion');
  note.candidate = { ...page, document: { ...page.document, blocks } };
}

function targets(blocks: readonly NoteDocumentBlock[]): string[] {
  return blocks.flatMap(block => {
    const result = targets(block.children);
    const target = field(block.content, 'targetId');
    if (block.type === 'childPage' && typeof target === 'string') {
      result.push(target);
    }
    return result;
  });
}

export function remove(blocks: readonly NoteDocumentBlock[], page: string): NoteDocumentBlock[] {
  return blocks.filter(block => !(block.type === 'childPage' && field(block.content, 'targetId') === page)).map(block => ({ ...block, children: remove(block.children, page) }));
}

function label(blocks: readonly NoteDocumentBlock[], page: string, title: string): NoteDocumentBlock[] {
  return blocks.map(block => {
    let content = block.content;
    if (block.type === 'childPage' && field(content, 'targetId') === page) {
      const fields = object(content);
      if (fields === null)
        throw new TypeError('invalid child-page content');
      content = { ...fields, labelSnapshot: title };
    }
    return {
      ...block,
      content,
      children: label(block.children, page, title),
    };
  });
}

function childBlock(blocks: readonly NoteDocumentBlock[], page: string): NoteDocumentBlock | null {
  for (const block of blocks) {
    if (block.type === 'childPage' && field(block.content, 'targetId') === page) {
      return structuredClone(block);
    }
    const child = childBlock(block.children, page);
    if (child !== null)
      return child;
  }
  return null;
}

async function ensure(backend: NoteBackend, db: Connection, group: PendingNote[], page: string): Promise<number> {
  const index = group.findIndex(note => id(note) === page);
  if (index >= 0)
    return index;
  await backend.authorize(db, page, true);
  const stored = await load(db, page);
  if (stored.status !== 'active')
    throw new Error('related note is not active');
  const path = canonical(stored), authority = await hbs.read(db, page);
  group.push({
    path,
    originalPath: path,
    scopeRequestId: backend.record.request_id,
    baseline: structuredClone(stored),
    candidate: stored,
    saved: null,
    reviewDocument: NoteDocumentSerde.decode(encodeJsonValue(field(authority, 'baseline') ?? null)),
    reviewMetadata: null,
    reviewedMetadata: false,
    manualEdited: false,
    imports: [],
  });
  return group.length - 1;
}

function modernize(blocks: readonly NoteDocumentBlock[], before: readonly NoteDocumentBlock[]): NoteDocumentBlock[] {
  return blocks.map(block => {
    const target = field(block.content, 'targetId');
    const old = childBlock(before, typeof target === 'string' ? target : '');
    const retained = old !== null && old.id === block.id;
    if (block.type === 'childPage' && !retained) {
      const props = block.props === null ? {} : object(block.props);
      if (props === null)
        throw new TypeError('invalid child-page props');
      return {
        ...block,
        type: 'researchObjectReference',
        props: { ...props, pageEntry: true },
        children: modernize(block.children, before),
      };
    }
    return { ...block, children: modernize(block.children, before) };
  });
}

export async function expand(backend: NoteBackend, db: Connection, group: PendingNote[]): Promise<void> {
  for (const note of group) {
    if (note.candidate !== null) {
      replaceBlocks(note, modernize(note.candidate.document.blocks, (note.saved ?? note.baseline)?.document.blocks ?? []));
    }
  }
  // New pages are independent resources; their page-entry entrance is accepted immediately.
  const creations = group.flatMap((note, index) => note.baseline === null && note.candidate !== null && note.candidate.parentId !== null ? [{
      index,
      source: note.candidate.parentId,
      page: note.candidate.pageId,
      title: note.candidate.title,
    }] : []);
  for (const { index, source, page, title } of creations) {
    const sourceIndex = await ensure(backend, db, group, source);
    const parentNote = member(group, sourceIndex);
    const entrance: NoteDocumentBlock = {
      id: randomUUID(),
      type: 'researchObjectReference',
      props: { pageEntry: true },
      content: {
        kind: 'reference',
        targetKind: 'note_page',
        targetId: page,
        labelSnapshot: title,
        quoteSnapshot: '',
      },
      children: [],
    };
    const accepted = noteReview.baselineDocument(parentNote);
    const parent = parentNote.candidate;
    if (parent === null)
      throw new Error('source page is proposed for deletion');
    replaceBlocks(parentNote, [...parent.document.blocks, entrance]);
    parentNote.reviewDocument = { ...accepted, blocks: [...accepted.blocks, structuredClone(entrance)] };
    const created = member(group, index);
    if (created.candidate === null) {
      throw new Error('created page is proposed for deletion');
    }
    created.candidate = { ...created.candidate, parentId: null };
  }
  const deleted: string[] = [];
  for (const change of structuredClone(group)) {
    if (change.candidate === null) {
      deleted.push(id(change));
      continue;
    }
    const baseline = change.baseline;
    if (baseline === null)
      continue;
    const after = targets(change.candidate.document.blocks);
    for (const child of targets(baseline.document.blocks)) {
      if (!after.includes(child)
        && !group.some(note => note.candidate !== null && pageEntries.targets(note.candidate.document.blocks).has(child))
        && !group.some(note => id(note) === child && note.candidate !== null && note.candidate.parentId !== baseline.pageId)) {
        deleted.push(child);
      }
    }
  }
  for (const page of deleted) {
    for (const row of await db.all(TEXT_SQL['note/effects.rs:expand'][0], [page])) {
      if (typeof row.id !== 'string')
        throw new Error('invalid child-page identity');
      member(group, await ensure(backend, db, group, row.id)).candidate = null;
    }
  }
  for (const change of structuredClone(group)) {
    const page = id(change);
    const old = change.baseline?.parentId ?? null;
    const next = change.candidate?.parentId ?? null;
    if (old !== next || change.candidate === null) {
      if (old !== null) {
        const note = member(group, await ensure(backend, db, group, old));
        const accepted = noteReview.baselineDocument(note);
        note.reviewDocument = { ...accepted, blocks: remove(accepted.blocks, page) };
        if (note.candidate !== null) {
          replaceBlocks(note, remove(note.candidate.document.blocks, page));
        }
      }
      if (next !== null) {
        const note = member(group, await ensure(backend, db, group, next));
        const existing = group.flatMap(note => note.baseline === null ? [] : [note.baseline]).map(note => childBlock(note.document.blocks, page)).find(block => block !== null);
        const parent = note.candidate;
        if (parent === null) {
          throw new Error('destination parent is proposed for deletion');
        }
        if (!targets(parent.document.blocks).includes(page)) {
          replaceBlocks(note, [
            ...parent.document.blocks,
            existing ?? {
              id: randomUUID(),
              type: 'researchObjectReference',
              props: { pageEntry: true },
              content: {
                kind: 'reference',
                targetKind: 'note_page',
                targetId: page,
                labelSnapshot: change.candidate?.title ?? '',
                quoteSnapshot: '',
              },
              children: [],
            },
          ]);
        }
      }
    }
    if (change.baseline !== null && change.candidate !== null && change.baseline.title !== change.candidate.title && change.candidate.parentId !== null) {
      const note = member(group, await ensure(backend, db, group, change.candidate.parentId));
      if (note.candidate !== null) {
        replaceBlocks(note, label(note.candidate.document.blocks, page, change.candidate.title));
      }
    }
  }
  for (const change of structuredClone(group)) {
    const parent = change.candidate;
    if (parent === null)
      continue;
    for (const child of targets(parent.document.blocks)) {
      const note = group.find(note => id(note) === child);
      let actual: string | null;
      if (note !== undefined) {
        if (note.candidate === null) {
          throw new Error('child page is proposed for deletion');
        }
        actual = note.candidate.parentId;
      } else {
        const row = await db.get(TEXT_SQL['note/effects.rs:expand'][1], [child]);
        if (row === undefined || row.parent_page_id !== null && typeof row.parent_page_id !== 'string') {
          throw new Error('child page is unavailable');
        }
        actual = row.parent_page_id;
      }
      if (actual !== parent.pageId) {
        throw new Error('child-page target belongs to another parent; use Move to to relocate it');
      }
    }
  }
  for (const change of structuredClone(group)) {
    const parent = change.candidate;
    if (parent === null)
      continue;
    for (const [position, child] of targets(parent.document.blocks).entries()) {
      let current = group.find(note => id(note) === child)?.candidate ?? null;
      if (current === null) {
        try {
          current = await load(db, child);
        } catch { }
      }
      if (current === null)
        throw new Error('child metadata unavailable');
      if (current.position !== BigInt(position)) {
        const note = member(group, await ensure(backend, db, group, child));
        if (note.candidate === null)
          throw new Error('child proposed for deletion');
        note.candidate = { ...note.candidate, position: BigInt(position) };
      }
    }
  }
  for (const change of group) {
    const candidate = change.candidate;
    if (candidate === null)
      continue;
    let parent = candidate.parentId;
    const visited = new Set([candidate.pageId]);
    while (parent !== null) {
      if (visited.has(parent)) {
        throw new Error('page hierarchy would contain a cycle');
      }
      visited.add(parent);
      const note = group.find(note => id(note) === parent);
      if (note !== undefined) {
        if (note.candidate === null)
          throw new Error('parent is proposed for deletion');
        parent = note.candidate.parentId;
      } else {
        parent = (await load(db, parent)).parentId;
      }
      if (visited.size > 128)
        throw new Error('page hierarchy depth limit');
    }
  }
  if (group.length > 128) {
    throw new Error('related note change group exceeds 128 pages');
  }
  const affected = new Set<string>();
  for (const note of group) {
    const before = note.saved ?? note.baseline;
    const left = before === null ? new Set<string>() : pageEntries.targets(before.document.blocks);
    const right = note.candidate === null ? new Set<string>() : pageEntries.targets(note.candidate.document.blocks);
    for (const page of new Set([...left, ...right])) {
      if (left.has(page) !== right.has(page))
        affected.add(page);
    }
  }
  for (const page of [...affected].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    if (group.some(note => id(note) === page))
      continue;
    const stored = await load(db, page);
    if (stored.status === 'trashed') {
      await backend.authorizeRestore(db, page);
    } else {
      await backend.authorize(db, page, true);
    }
    const path = canonical(stored), authority = await hbs.read(db, page);
    group.push({
      path,
      originalPath: path,
      scopeRequestId: backend.record.request_id,
      baseline: structuredClone(stored),
      candidate: stored,
      saved: null,
      reviewDocument: NoteDocumentSerde.decode(encodeJsonValue(field(authority, 'baseline') ?? null)),
      reviewMetadata: null,
      reviewedMetadata: false,
      manualEdited: false,
      imports: [],
    });
  }
}
