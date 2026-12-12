// Original approved note authoring backend. S, pending D and accepted review B remain distinct.
import { createHash } from 'node:crypto';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { TextBackend, TextSnapshot, TextChange, TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import * as sourceAddress from '@research-assistant/agent-core/text-patch/address';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import type { OwnedWorkspaceScope } from '../workspace-resources.mts';
import type { NoteDocument } from '../../notes/model.mts';
import * as textView from '../../notes/text-view/index.mts';
import * as addresses from './addresses.mts';
import * as admission from './note/admission.mts';
import * as scope from './note/scope.mts';
import * as resources from './note/resources.mts';
import * as effects from './note/effects.mts';
import * as blockMoves from './note/block-moves.mts';
import * as backend from './note/backend.mts';
import * as resourceTools from '../context-session/resource-tools.mts';
import * as resourceGrants from '../context-session/resource-grants.mts';
import type { InventoryAnswers } from '../context-session/inventory-questions.mts';
import type { LabelAnswers } from '../context-session/label-questions.mts';
import type { OwnershipAnswers } from '../context-session/ownership-questions.mts';
import { extractContextBindingTargets, extractNoteAddressIds, hasNoteTargetProviders, observeBlockPages, observeNoteTargets, type NoteTargetObservations } from '../context-session/note-target-questions.mts';
import * as review from './note-review/index.mts';
import { TEXT_SQL } from './original-sql.mts';
import { load, pending, canonical, StoredNoteSerde, PendingNotesSerde, type PendingNote, type StoredNote } from './note/storage.mts';
import { field } from './json.mts';

export { load, pending, canonical, PendingNoteSerde, PendingNotesSerde, StoredNoteSerde, ReviewMetadataSerde } from './note/storage.mts';
export type { PendingNote, StoredNote, ReviewMetadata } from './note/storage.mts';
export * as delivery from './note/delivery.mts';
export * as scope from './note/scope.mts';
const uuid = defineSerde<string>({ kind: 'uuid' });
const uuidParse = (value: string) => uuid.decode(encodeJsonValue(value));

function isUuid(value: string) {
  try {
    uuidParse(value);
    return true;
  } catch {
    return false;
  }
}

function v5(namespace: string, value: string) {
  const digest = createHash('sha1').update(Buffer.from(namespace.replaceAll('-', ''), 'hex')).update(value).digest().subarray(0, 16);
  digest[6] = (digest[6]! & 15) | 80;
  digest[8] = (digest[8]! & 63) | 128;
  const text = digest.toString('hex');
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

export function checkImports(owner: NoteBackend, db: Connection, note: PendingNote) {
  return resources.checkImports(owner, db, note);
}

export function checkReferences(owner: NoteBackend, db: Connection, notes: readonly PendingNote[], target: PendingNote) {
  return resources.validate(owner, db, notes.map(note => ({
    ...structuredClone(note),
    candidate: note.path === target.path ? structuredClone(note.candidate) : null,
  })));
}

export function address(path: string): [string | null, string] {
  const parts = path.split('/');
  if (parts.length !== 3 || parts[0] !== 'notes') {
    throw new Error('invalid note virtual path');
  }
  let parent: string | null = null;
  if (parts[1] !== 'root') {
    try {
      parent = uuidParse(parts[1]!);
    } catch {
      throw new Error('invalid note parent');
    }
  }
  const leaf = parts[2]!;
  if (!leaf.endsWith('.md') || leaf.length === 3) {
    throw new Error('note path must end in .md');
  }
  return [parent, leaf.slice(0, -3)];
}

function collectPendingTargets(notes: readonly PendingNote[]): {
  blockIds: string[];
  memberIds: string[];
} {
  const blockIds: string[] = [];
  const memberIds: string[] = [];
  for (const note of notes) {
    for (const [id] of note.imports)
      memberIds.push(id);
    if (note.candidate) {
      for (const asset of resources.assets(note.candidate.document.blocks)) {
        if (asset.startsWith('import://'))
          memberIds.push(asset.slice(9));
      }
      for (const [kind, id] of resources.references(note.candidate.document.blocks)) {
        if (kind === 'reading_note')
          blockIds.push(id);
      }
    }
  }
  return { blockIds, memberIds };
}

export function collectNoteTargetsFromNotes(notes: readonly PendingNote[]) {
  return collectPendingTargets(notes);
}

export class NoteBackend implements TextBackend {
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, readonly scope: OwnedWorkspaceScope | null = null, readonly inventories?: InventoryAnswers, readonly labels?: LabelAnswers, readonly ownership?: OwnershipAnswers, readonly noteTargets?: NoteTargetObservations) { }
  async withCurrentInventory(paths: readonly string[] = [], afterTexts: readonly (string | null)[] = [], existingNotes: readonly PendingNote[] = []) {
    const tools = new resourceTools.ResourceTools(this.store, this.record, this.scope);
    const blockIds = extractNoteAddressIds(paths);
    const memberIds: string[] = [];
    for (const text of afterTexts) {
      if (text === null)
        continue;
      for (const match of text.matchAll(/import:\/\/([^\s"'<>)\]]+)/gu)) {
        if (match[1])
          memberIds.push(match[1]);
      }
      try {
        const [, parsed] = textView.parse('00000000-0000-4000-0000-000000000000', text);
        for (const asset of resources.assets(parsed.blocks)) {
          if (asset.startsWith('import://'))
            memberIds.push(asset.slice(9));
        }
        for (const [kind, id] of resources.references(parsed.blocks)) {
          if (kind === 'reading_note')
            blockIds.push(id);
        }
      } catch { }
    }
    let prior = existingNotes;
    if (prior.length === 0 && afterTexts.length > 0 && hasNoteTargetProviders(this.store)) {
      try {
        const guard = await this.store.connection();
        try {
          prior = await pending(guard.raw, this.record.conversation_id);
        } finally {
          await guard.close();
        }
      } catch { }
    }
    const fromPending = collectPendingTargets(prior);
    const fromContext = extractContextBindingTargets([this.record]);
    blockIds.push(...fromPending.blockIds, ...fromContext.blockIds);
    memberIds.push(...fromPending.memberIds);
    return new NoteBackend(this.store, this.record, this.scope, await tools.inventoriesFor(), await tools.labelsFor({
      callId: '',
      name: 'research_list_sources',
      namespace: null,
      arguments: {},
    } as never), await tools.ownershipFor(), await observeNoteTargets(this.store, blockIds, memberIds, undefined, paths, fromContext.pageIds));
  }
  async location(db: Connection, path: string, moving: string | null): Promise<[string | null, string]> {
    if (!path.startsWith('source://'))
      return address(path);
    if (moving !== null) {
      const parts = sourceAddress.parse(path);
      if (parts.length === 1 && parts[0] === 'notes')
        return [null, moving];
      const target = await addresses.resolve(db, this.record, path, this.labels, this.noteTargets?.blockPages, this.noteTargets?.addressRoots);
      if (target.kind !== 'Note') {
        throw new Error('move destination must be a note or the notes directory');
      }
      return [target.page, moving];
    }
    const target = await addresses.resolve(db, this.record, path, this.labels, this.noteTargets?.blockPages, this.noteTargets?.addressRoots);
    if (target.kind !== 'Note')
      throw new Error('source does not identify a note');
    return [target.parent, target.page];
  }
  async modelEligible(db: Connection) {
    const row = await db.get(TEXT_SQL['note.rs:model_eligible'][0], [this.record.conversation_id, this.record.turn_id]);
    if (row && Boolean(Object.values(row)[0])) {
      throw new Error('turn finished; recover the original result or start a new submission');
    }
  }
  async editorTargets(paths: readonly string[], includeCandidates: boolean) {
    const blockPages = this.noteTargets?.blockPages ?? await observeBlockPages(this.store, extractNoteAddressIds(paths));
    const self = blockPages === undefined || this.noteTargets?.blockPages !== undefined ? this : new NoteBackend(this.store, this.record, this.scope, this.inventories, this.labels, this.ownership, { ...this.noteTargets, blockPages });
    const db = await this.store.connection();
    try {
      return await admission.targets(self, db.raw, paths, includeCandidates);
    } finally {
      await db.close();
    }
  }
  async authorize(db: Connection, page: string, write: boolean) {
    const row = await db.get(TEXT_SQL['note.rs:authorize'][0], [this.record.conversation_id]);
    if (!row || !Boolean(Object.values(row)[0])) {
      throw new Error('conversation is unavailable or archived');
    }
    if (await scope.authorized(db, this.record, page, write, this.noteTargets) || await resourceTools.noteAccess(this.store, this.record, db, page, write, this.scope, this.inventories, this.labels, this.ownership) || await scope.authorizedCreation(this, db, page)) {
      return;
    }
    throw new Error('note is outside the selected resource access');
  }
  async authorizeRestore(db: Connection, page: string) {
    const granted = this.record.input.context.some(source => {
      const resource = resourceGrants.resource(source);
      try {
        return resource?.kind === 'note' && resource.resourceId === page && source.anchor !== null && field(decodeJsonValue(Buffer.from(source.anchor)), 'contextAccess') === 'readWrite';
      } catch {
        return false;
      }
    });
    const row = await db.get(TEXT_SQL['note.rs:authorize_restore'][0], [page]);
    if (row && Boolean(Object.values(row)[0]) && (granted || await scope.restorable(db, this.record, page))) {
      return;
    }
    await this.authorize(db, page, true);
  }
  async current(db: Connection, path: string, saved: boolean): Promise<StoredNote> {
    let page: string;
    if (saved && path.startsWith('source://')) {
      const target = await addresses.resolveSaved(db, this.record, path, this.labels, this.noteTargets?.blockPages, this.noteTargets?.addressRoots);
      if (target.kind !== 'Note')
        throw new Error('source is not a saved note');
      page = target.page;
    } else {
      page = (await this.location(db, path, null))[1];
    }
    if (!saved) {
      const candidate = (await pending(db, this.record.conversation_id)).find(note => isUuid(page) ? (note.candidate ?? note.baseline)?.pageId === page : note.path === path || note.originalPath === path);
      if (candidate) {
        await admission.checkSaved(db, candidate, this.record.request_id);
        if (!candidate.candidate)
          throw new Error('note is proposed for deletion');
        await this.authorize(db, candidate.candidate.pageId, false);
        return candidate.candidate;
      }
    }
    if (!isUuid(page))
      throw new Error("read the new note's returned canonical path");
    await this.authorize(db, page, false);
    const current = await load(db, page);
    if (current.status !== 'active' || !path.startsWith('source://') && (address(path)[0] !== current.parentId || address(path)[1] !== current.pageId)) {
      throw new Error('note moved or is not active; rediscover its path');
    }
    return current;
  }
  async snapshot(db: Connection, path: string, saved: boolean): Promise<TextSnapshot> {
    const note = await this.current(db, path, saved);
    const text = textView.render(scope.view(this.record, note), note.title);
    const [title, parsed] = textView.parse(note.pageId, text);
    if (textView.render(parsed, title) !== text) {
      throw new Error(`MODEL_NOTE_TEXT_VIEW_UNSTABLE: note text encoding changed during round-trip; page=${note.pageId}; request=${this.record.request_id}; preserve editor content; this is a text codec failure, not a save conflict`);
    }
    const row = await db.get(TEXT_SQL['note.rs:snapshot'][0], [this.record.conversation_id, note.pageId]);
    const generation = row ? BigInt(row.generation as bigint) : 0n;
    return {
      path: path.startsWith('source://') ? sourceAddress.format(sourceAddress.parse(path)) : canonical(note),
      name: note.title,
      version: `note:${note.revision}:${saved ? 0n : generation}:sha256:${createHash('sha256').update(text).digest('hex')}:mapping:${createHash('sha256').update(StoredNoteSerde.encode(note)).digest('hex')}`,
      text,
    };
  }
  async prepare(db: Connection, changes: readonly TextChange[], request: string): Promise<PendingNote[]> {
    await this.modelEligible(db);
    const group = await admission.pendingChanges(this, db, changes);
    const addressed = new Set<string>();
    for (const existing of group) {
      await admission.checkSaved(db, existing, this.record.request_id);
    }
    for (const change of changes) {
      const current = change.before === null ? null : await this.current(db, change.path, false);
      let parent: string | null;
      let name: string;
      if (current === null && change.path.startsWith('source://')) {
        parent = (await this.location(db, change.path, null))[1];
        name = 'new-page';
      } else {
        [parent, name] = await this.location(db, change.destination ?? change.path, change.destination !== null && current !== null ? current.pageId : null);
      }
      const identity = current?.pageId ?? parent ?? name;
      if (addressed.has(identity)) {
        throw new Error('the same note is addressed more than once through source aliases');
      }
      addressed.add(identity);
      if (current) {
        if (scope.selected(this.record, current.pageId) !== null && (change.destination !== null || change.after === null)) {
          throw new Error('a selected-block view cannot move or recycle its page');
        }
        await this.authorize(db, current.pageId, true);
        const actual = await this.snapshot(db, change.path, false);
        if (change.before === null || change.before.version !== actual.version || change.before.text !== actual.text) {
          throw new Error('candidate changed since patch preparation');
        }
        if (change.destination !== null) {
          if (name !== current.pageId) {
            throw new Error('Move to preserves the page ID; change the parent directory only');
          }
          if (change.destination !== canonical(current) && parent !== null) {
            await this.authorize(db, parent, true);
          }
        }
      } else {
        if (parent === null)
          throw new Error('new notes require an authorized parent page');
        if (scope.selected(this.record, parent) !== null) {
          throw new Error('page creation requires a full-parent note grant');
        }
        await this.authorize(db, parent, true);
        if (isUuid(name)) {
          const row = await db.get(TEXT_SQL['note.rs:prepare'][0], [name]);
          if (row && Boolean(Object.values(row)[0])) {
            throw new Error('creation target exists');
          }
        }
        if (!change.path.startsWith('source://') && group.some(note => note.path === change.path)) {
          throw new Error('creation target already proposed');
        }
      }
      const page = current?.pageId ?? v5(this.record.conversation_id, `${request}:${change.path}`);
      const priorIndex = group.findIndex(note => (note.candidate ?? note.baseline)?.pageId === page);
      const prior = priorIndex < 0 ? null : group[priorIndex]!;
      const baseline = prior ? structuredClone(prior.baseline) : structuredClone(current);
      let candidate: StoredNote | null = null;
      if (change.after !== null) {
        const empty: NoteDocument = {
          title: null,
          schemaVersion: 1n,
          pageId: page,
          blocks: [],
        };
        let title: string;
        let document: NoteDocument;
        if (current && change.before) {
          [title, document] = textView.mappedCandidate(scope.view(this.record, current), current.title, change.before.text, change.after, change.edits);
          document = scope.merge(this.record, current, title, document);
        } else {
          [title, document] = textView.candidate(empty, change.after);
        }
        let position: bigint;
        if (current && current.parentId === parent) {
          position = current.position;
        } else {
          const row = await db.get(TEXT_SQL['note.rs:prepare'][1], [parent]);
          if (!row)
            throw new Error('note position unavailable');
          position = BigInt(Object.values(row)[0] as bigint);
        }
        candidate = {
          pageId: page,
          title,
          parentId: parent,
          position,
          revision: current?.revision ?? 0n,
          status: 'active',
          document,
        };
      }
      if (baseline === null && candidate === null) {
        if (priorIndex >= 0)
          group.splice(priorIndex, 1);
        for (const note of group) {
          if (note.candidate) {
            note.candidate = {
              ...note.candidate,
              document: {
                ...note.candidate.document,
                blocks: effects.remove(note.candidate.document.blocks, page),
              },
            };
          }
        }
        continue;
      }
      const next: PendingNote = {
        path: candidate ? canonical(candidate) : change.path,
        originalPath: prior && prior.baseline === null ? prior.originalPath : change.path,
        scopeRequestId: this.record.request_id,
        reviewDocument: structuredClone(prior?.reviewDocument ?? null),
        reviewMetadata: structuredClone(prior?.reviewMetadata ?? null),
        reviewedMetadata: prior !== null && review.metadataEqual(prior.candidate, candidate) && prior.reviewedMetadata,
        manualEdited: prior?.manualEdited ?? false,
        saved: structuredClone(prior?.saved ?? null),
        baseline,
        candidate,
        imports: structuredClone(prior?.imports ?? []),
      };
      if (priorIndex >= 0) {
        group[priorIndex] = next;
      } else {
        group.push(next);
      }
    }
    blockMoves.resolve(group);
    await effects.expand(this, db, group);
    await resources.validate(this, db, group);
    if (PendingNotesSerde.encode(group).length > 32 * 1024 * 1024) {
      throw new Error('candidate group exceeds 32 MiB; use a smaller group');
    }
    return group;
  }
  read(path: string, saved: boolean, remember: boolean) {
    return backend.read(this, path, saved, remember);
  }
  preflight(changes: readonly TextChange[]) {
    return backend.preflight(this, changes);
  }
  commit(requestId: string, changes: TextChange[]) {
    return backend.commit(this, requestId, changes);
  }
  query(requestId: string): Promise<TargetResult[] | null> {
    return backend.query(this, requestId);
  }
}
