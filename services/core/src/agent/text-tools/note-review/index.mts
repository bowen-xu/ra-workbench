// User-only rich review. D/B remain distinct from the formal saved CAS credential S.
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { NoteDocumentSerde, validateTitle, type NoteDocument } from '../../../notes/model.mts';
import * as textView from '../../../notes/text-view/index.mts';
import { validatePreserving } from '../../../notes/document-validation.mts';
import { PendingNoteSerde, StoredNoteSerde, ReviewMetadataSerde, type PendingNote, type StoredNote, type ReviewMetadata } from '../note/storage.mts';
import * as decisions from '../decisions.mts';
import { observe, type Observations } from '../decisions/authorization.mts';
import * as chunks from './chunks.mts';
import * as projection from './projection.mts';
import * as history from './history.mts';
import * as creation from './creation.mts';
import * as retainCurrent from './retain-current.mts';
import * as persistence from './persistence.mts';
import type { ReviewInstall, Guard } from '../editor-barrier.mts';
import { Failure } from '../decision-requests.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { TEXT_SQL } from '../original-sql.mts';
import { errorText } from '../json.mts';

export * as chunks from './chunks.mts';
export * as snapshots from './snapshots.mts';
export * as views from './views.mts';
export * as persistence from './persistence.mts';
export { legacyHbsBaseline, legacyHbsCheckpoint, synchronizeHbsCommit } from './hbs.mts';
export { checkNavigation, synchronizeNavigation } from './navigation.mts';
export { synchronizeMetadata } from './persistence.mts';

export interface Request {
  conversationId: string;
  proposalId: string;
  generation: bigint;
  requestId: string;
  pageId: string;
  action: string;
  chunkId: string | null;
  document: NoteDocument | null;
  historyRequestId: string | null;
  direction: string | null;
  expectedRevision: bigint | null;
}

export interface Receipt {
  requestId: string;
  proposalId: string;
  action: string;
  generation: bigint;
  review: decisions.Review | null;
  pages: StoredNote[];
}
const string = { kind: 'string' } as const;
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    proposalId: { shape: string },
    generation: { shape: { kind: 'i64' } },
    requestId: { shape: { kind: 'uuid' } },
    pageId: { shape: string },
    action: { shape: string },
    chunkId: { shape: { kind: 'option', item: string } },
    document: { shape: { kind: 'option', item: NoteDocumentSerde.shape } },
    historyRequestId: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    direction: { shape: { kind: 'option', item: string } },
    expectedRevision: {
      shape: { kind: 'option', item: { kind: 'i64' } },
      default: null,
      skipNone: true,
    },
  },
});
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    requestId: { shape: { kind: 'uuid' } },
    proposalId: { shape: string },
    action: { shape: string },
    generation: { shape: { kind: 'i64' } },
    review: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => decisions.ReviewSerde.shape } } },
    pages: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StoredNoteSerde.shape } } },
  },
});

export function metadataEqual(a: StoredNote | null, b: StoredNote | null) {
  return a === null || b === null ? a === b : a.pageId === b.pageId && a.title === b.title && a.parentId === b.parentId && a.position === b.position && a.status === b.status;
}

export function metadataPending(note: PendingNote) {
  return !Buffer.from(ReviewMetadataSerde.encode(baselineMetadata(note))).equals(Buffer.from(ReviewMetadataSerde.encode(metadata(note.candidate))));
}

export function metadata(page: StoredNote | null): ReviewMetadata {
  return {
    exists: page !== null,
    title: page?.title ?? null,
    parentId: page?.parentId ?? null,
    position: page?.position ?? 0n,
    status: page?.status ?? null,
  };
}

export function baselineMetadata(note: PendingNote) {
  return structuredClone(note.reviewMetadata ?? metadata(note.baseline));
}

export function baselineDocument(note: PendingNote) {
  let document = structuredClone(note.reviewDocument ?? note.baseline?.document ?? null);
  if (document === null) {
    const page = note.candidate;
    if (!page)
      throw new Error('pending identity');
    document = { ...chunks.empty(page.pageId), title: page.document.title ?? page.title };
  }
  if (document.title === null) {
    document = {
      ...document,
      title: baselineMetadata(note).title ?? note.baseline?.title ?? note.candidate?.title ?? null,
    };
  }
  return document;
}

export function id(note: PendingNote) {
  const page = note.candidate ?? note.baseline;
  if (!page)
    throw new Error('pending identity');
  return page.pageId;
}

export function resolved(note: PendingNote) {
  return !metadataPending(note) && chunks.equal(baselineDocument(note), note.candidate?.document ?? chunks.empty(id(note)));
}

function unchanged(note: PendingNote) {
  return metadataEqual(note.baseline, note.candidate) && (note.baseline === null || note.candidate === null ? note.baseline === note.candidate : chunks.equal(note.baseline.document, note.candidate.document));
}

export async function manualPending(db: Connection, pages: readonly StoredNote[]) {
  for (const page of pages) {
    const row = await db.get(TEXT_SQL['note_review/mod.rs:manual_pending'][0], [page.pageId]);
    if (row && Boolean(Object.values(row)[0]))
      return true;
  }
  return false;
}
const uuid = defineSerde<string>({ kind: 'uuid' });
const nil = '00000000-0000-0000-0000-000000000000';

export function validate(request: Request) {
  let validPage = true;
  try {
    uuid.decode(encodeJsonValue(request.pageId));
  } catch {
    validPage = false;
  }
  if (request.requestId === nil || request.conversationId === nil || request.generation < 1n || request.proposalId === '' || Buffer.byteLength(request.proposalId) > 256 || request.chunkId !== null && (request.chunkId === '' || Buffer.byteLength(request.chunkId) > 128) || !validPage || !['keep', 'undo', 'edit', 'restore', 'retain-current'].includes(request.action)) {
    throw new Error('invalid note review request');
  }
  if (['edit', 'retain-current'].includes(request.action) !== (request.document !== null) || (request.action === 'restore') !== (request.historyRequestId !== null) || (request.action === 'restore') !== (request.direction !== null) || request.chunkId !== null && !['keep', 'undo'].includes(request.action) || (request.action === 'retain-current') !== (request.expectedRevision !== null) || request.expectedRevision !== null && request.expectedRevision < 0n) {
    throw new Error('note review request payload does not match its action');
  }
}

export async function agentResolveNoteTextPatch(store: AppStore, request: Request) {
  try {
    return await resolve(store, request);
  } catch (cause) {
    const message = errorText(cause);
    throw new Failure(message.includes('completion is unknown') ? 'unknown' : 'failed', message);
  }
}

export async function resolve(store: AppStore, request: Request): Promise<Receipt> {
  validate(request);
  if (request.action === 'retain-current') {
    return retainCurrent.resolveIn(store, request);
  }
  const creationReceipt = await creation.settlePublishedCreation(store, request);
  if (creationReceipt !== null)
    return creationReceipt;
  const db = await store.connection();
  let targets: Set<string>;
  try {
    const receipt = await history.existing(db.raw, request);
    if (receipt !== null)
      return receipt;
    targets = request.action === 'restore' ? await history.targets(db.raw, request) : new Set((await decisions.group(db.raw, request.conversationId, request.proposalId))[1].map(id));
  } finally {
    await db.close();
  }
  const guard = request.action === 'edit' ? null : await store.textEditors().acquirePages(targets);
  try {
    const origin = request.action === 'restore' ? 'restore' : 'review';
    const recordHistory = request.action !== 'restore';
    const requestId = request.requestId;
    const receipt = await resolveIn(store, request);
    if (guard) {
      const reviews = new Map<string, ReviewInstall>();
      for (const page of receipt.review?.pages ?? []) {
        if (page.reviewDocument !== null) {
          reviews.set(page.pageId, {
            baseline: structuredClone(page.reviewDocument),
            origin,
            requestId: recordHistory ? requestId : null,
            addToHistory: recordHistory,
          });
        }
      }
      await guard.completeReview(receipt.pages, reviews);
    }
    return receipt;
  } finally {
    if (guard)
      await guard[Symbol.asyncDispose]();
  }
}

async function observeReview(store: AppStore, request: Request): Promise<Observations | undefined> {
  if (store.contextSourceProviders() === null)
    return undefined;
  try {
    const db = await store.connection();
    let notes: PendingNote[];
    try {
      if (await history.existing(db.raw, request) !== null)
        return { notRequired: true };
      notes = request.action === 'restore' ? (await history.restore(db.raw, request))[1] : (await decisions.groupForEdit(db.raw, request.conversationId, request.proposalId, request.action === 'edit'))[1];
    } finally {
      await db.close();
    }
    return await observe(store, request.conversationId, notes);
  } catch (failure) {
    return { failure };
  }
}

export async function resolveIn(store: AppStore, request: Request): Promise<Receipt> {
  validate(request);
  if (request.action === 'retain-current') {
    return retainCurrent.resolveIn(store, request);
  }
  const observations = await observeReview(store, request);
  const db = await store.connection();
  try {
    await db.raw.exec('begin immediate');
    try {
      const receipt = await history.existing(db.raw, request);
      if (receipt !== null) {
        await db.raw.exec('rollback');
        return receipt;
      }
      let before: PendingNote[];
      let group: PendingNote[];
      if (request.action === 'restore') {
        [before, group] = await history.restore(db.raw, request);
      } else {
        const [generation, notes] = await decisions.groupForEdit(db.raw, request.conversationId, request.proposalId, request.action === 'edit');
        if (generation !== request.generation) {
          throw new Error('proposal changed; read the latest review before deciding');
        }
        before = structuredClone(notes);
        group = notes;
      }
      if (!await decisions.matches(db.raw, group)) {
        throw new Error('saved note changed; preserve current input and compare the saved version');
      }
      if (request.action !== 'restore') {
        const selected = group.find(note => id(note) === request.pageId);
        if (!selected)
          throw new Error('page is outside this proposal');
        mutate(selected, request);
      }
      await decisions.authorize(store, db.raw, request.conversationId, group, false, observations);
      for (const note of group) {
        if (note.candidate) {
          const page = note.candidate;
          const mapping = note.baseline?.document ?? page.document;
          validatePreserving(page.document, mapping);
          const text = textView.render(page.document, page.title);
          const [title, parsed] = textView.parse(page.pageId, text);
          if (textView.render(parsed, title) !== text) {
            throw new Error('candidate cannot be projected losslessly; preserve editor input');
          }
        }
      }
      const generation = request.generation + 1n;
      if (generation > 9223372036854775807n) {
        throw new Error('proposal generation overflow');
      }
      let pages = group.some(note => note.saved !== null) ? await persistence.checkpoint(db.raw, group) : [];
      await persistGroup(db.raw, request, generation, group);
      if (group.every(resolved)) {
        const action = request.action !== 'restore' && group.every(unchanged) && !group.some(note => note.manualEdited) ? 'reject' : 'accept';
        const completed = (await decisions.decideIn(store, db.raw, {
          conversationId: request.conversationId,
          proposalId: request.proposalId,
          generation,
          requestId: request.requestId,
          action,
        }, observations)).pages;
        if (pages.length === 0)
          pages = completed;
      }
      const review = await decisions.reviewSelected(db.raw, request.conversationId, request.proposalId, null);
      const outcome: Receipt = {
        requestId: request.requestId,
        proposalId: request.proposalId,
        action: request.action,
        generation,
        review,
        pages,
      };
      await history.persist(db.raw, request, outcome, before, group);
      await db.raw.exec('commit');
      return outcome;
    } catch (cause) {
      try {
        await db.raw.exec('rollback');
      } catch { }
      throw cause;
    }
  } finally {
    await db.close();
  }
}

function mutate(note: PendingNote, request: Request) {
  if (request.action === 'undo' && request.chunkId === null && !baselineMetadata(note).exists && note.saved === null) {
    throw new Error('new page and its parent relationships require whole-group Undo');
  }
  let baseline = baselineDocument(note);
  let candidate = structuredClone(note.candidate?.document ?? chunks.empty(id(note)));
  if (request.action === 'edit') {
    if (request.document === null)
      throw new Error('missing editor document');
    const edited = projection.preserve(candidate, request.document);
    note.manualEdited ||= !chunks.equal(candidate, edited);
    if (note.candidate === null) {
      throw new Error('a recycled candidate has no editable body');
    }
    baseline = chunks.synchronize(baseline, candidate, edited);
    candidate = edited;
  } else {
    [baseline, candidate] = chunks.resolve(baseline, candidate, request.chunkId, request.action === 'keep');
    if (request.chunkId === null && note.saved === null) {
      if (request.action === 'undo') {
        const original = baselineMetadata(note);
        note.candidate ??= structuredClone(note.baseline);
        if (note.candidate === null) {
          throw new Error('metadata restore lost the page identity');
        }
        if (original.title === null)
          throw new Error('metadata baseline lost its title');
        if (original.status === null)
          throw new Error('metadata baseline lost its status');
        note.candidate = {
          ...note.candidate,
          title: original.title,
          parentId: original.parentId,
          position: original.position,
          status: original.status,
        };
      }
      note.reviewMetadata = metadata(note.candidate);
      note.reviewedMetadata = true;
    }
  }
  installDocument(note, candidate);
  note.reviewDocument = baseline;
}

export function installDocument(note: PendingNote, document: NoteDocument) {
  if (note.candidate !== null) {
    note.candidate = {
      ...note.candidate,
      title: document.title === null ? note.candidate.title : validateTitle(document.title) ?? '无标题',
      document,
    };
  }
}

async function persistGroup(db: Connection, request: Request, generation: bigint, group: readonly PendingNote[]) {
  const optionalStored = defineSerde({ kind: 'option', item: { kind: 'ref', resolve: () => StoredNoteSerde.shape } });
  for (const note of group) {
    await db.run(TEXT_SQL['note_review/mod.rs:persist_group'][0], [
      request.conversationId,
      id(note),
      generation,
      new TextDecoder().decode(optionalStored.encode(note.baseline)),
      new TextDecoder().decode(PendingNoteSerde.encode(note)),
      request.proposalId,
      note.saved !== null ? 2 : 1,
    ]);
  }
}
