// User-only proposal review/application; a model tool cannot accept a note proposal.
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { NoteDocumentSerde, type NoteDocument } from '../../notes/model.mts';
import { apply as applyChanges, type PageChange } from '../../notes/text-change-set.mts';
import * as hbs from '../../notes/hbs.mts';
import { PendingNoteSerde, StoredNoteSerde, load, type StoredNote, type PendingNote } from './note/storage.mts';
import * as noteReview from './note-review/index.mts';
import * as persistence from './note-review/persistence.mts';
import * as views from './note-review/views.mts';
import * as snapshots from './note-review/snapshots.mts';
import { ChunkSerde, type Chunk } from './note-review/chunks.mts';
import { authorize, observe, type Observations } from './decisions/authorization.mts';
import * as decisionRequests from './decision-requests.mts';
import { TEXT_SQL } from './original-sql.mts';

export { authorize } from './decisions/authorization.mts';

export interface Review {
  persistenceVersion: number;
  proposalId: string;
  generation: bigint;
  pages: PageReview[];
  baselineMatches: boolean;
  state: string;
  operationGeneration: bigint;
  wholeUndoAvailable: boolean;
}

export interface PageReview {
  pageId: string;
  path: string;
  title: string;
  kind: string;
  before: string | null;
  after: string | null;
  beforeDocument: NoteDocument | null;
  afterDocument: NoteDocument | null;
  reviewDocument: NoteDocument | null;
  chunks: Chunk[];
  metadataPending: boolean;
  structuralMetadataPending: boolean;
  expectedRevision: bigint | null;
  recovery: PageRecovery | null;
}

export interface PageRecovery {
  currentRevision: bigint;
  status: string;
}

export interface Decision {
  conversationId: string;
  proposalId: string;
  generation: bigint;
  requestId: string;
  action: string;
}

export interface Receipt {
  requestId: string;
  proposalId: string;
  action: string;
  generation: bigint;
  pages: StoredNote[];
  originals: PendingNote[];
}
const string = { kind: 'string' } as const;
const optionString = { kind: 'option', item: string } as const;
const optionDocument = { kind: 'option', item: NoteDocumentSerde.shape } as const;
export const PageRecoverySerde = defineSerde<PageRecovery>({
  kind: 'struct',
  denyUnknown: false,
  fields: { currentRevision: { shape: { kind: 'i64' } }, status: { shape: string } },
});
export const PageReviewSerde = defineSerde<PageReview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    pageId: { shape: string },
    path: { shape: string },
    title: { shape: string },
    kind: { shape: string },
    before: { shape: optionString },
    after: { shape: optionString },
    beforeDocument: { shape: optionDocument },
    afterDocument: { shape: optionDocument },
    reviewDocument: { shape: optionDocument },
    chunks: { shape: { kind: 'array', item: ChunkSerde.shape } },
    metadataPending: { shape: { kind: 'bool' } },
    structuralMetadataPending: { shape: { kind: 'bool' }, default: false },
    expectedRevision: { shape: { kind: 'option', item: { kind: 'i64' } } },
    recovery: {
      shape: { kind: 'option', item: PageRecoverySerde.shape },
      default: null,
      skipNone: true,
    },
  },
});
export const ReviewSerde = defineSerde<Review>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    persistenceVersion: { shape: { kind: 'u8' }, default: 0 },
    proposalId: { shape: string },
    generation: { shape: { kind: 'i64' } },
    pages: { shape: { kind: 'array', item: PageReviewSerde.shape } },
    baselineMatches: { shape: { kind: 'bool' } },
    state: { shape: string },
    operationGeneration: { shape: { kind: 'i64' } },
    wholeUndoAvailable: { shape: { kind: 'bool' } },
  },
});
export const DecisionSerde = defineSerde<Decision>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    proposalId: { shape: string },
    generation: { shape: { kind: 'i64' } },
    requestId: { shape: { kind: 'uuid' } },
    action: { shape: string },
  },
});
export const ReceiptSerde = defineSerde<Receipt>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    requestId: { shape: { kind: 'uuid' } },
    proposalId: { shape: string },
    action: { shape: string },
    generation: { shape: { kind: 'i64' }, default: 0n },
    pages: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => StoredNoteSerde.shape } } },
    originals: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => PendingNoteSerde.shape } } },
  },
});
const samePage = (a: StoredNote | null, b: StoredNote | null) => a === null || b === null ? a === b : Buffer.from(StoredNoteSerde.encode(a)).equals(Buffer.from(StoredNoteSerde.encode(b)));

export async function active(db: Connection, conversation: string) {
  const row = await db.get(TEXT_SQL['decisions.rs:active'][0], [conversation]);
  if (conversation === '00000000-0000-0000-0000-000000000000' || !row || !Boolean(Object.values(row)[0])) {
    throw new Error('conversation is unavailable or archived');
  }
}

export function group(db: Connection, conversation: string, proposal: string) {
  return groupForEdit(db, conversation, proposal, false);
}

export async function groupForEdit(db: Connection, conversation: string, proposal: string, allowSaved: boolean): Promise<[bigint, PendingNote[]]> {
  await active(db, conversation);
  const rows = await db.all(TEXT_SQL['decisions.rs:group_for_edit'][0], [conversation, proposal, allowSaved ? 1 : 0]);
  if (rows.length === 0)
    throw new Error('proposal is no longer pending');
  const generation = BigInt(rows[0]!.generation as bigint);
  if (rows.some(row => BigInt(row.generation as bigint) !== generation)) {
    throw new Error('proposal generation mismatch');
  }
  return [generation, rows.map(row => PendingNoteSerde.decode(Buffer.from(String(row.candidate_json))))];
}

export async function matches(db: Connection, notes: readonly PendingNote[]) {
  for (const note of notes)
    if (!await persistence.matches(db, note))
      return false;
  return true;
}

export function review(db: Connection, conversation: string) {
  return reviewForPage(db, conversation, null);
}

export async function reviewForPage(db: Connection, conversation: string, page: string | null): Promise<Review | null> {
  await active(db, conversation);
  const row = await db.get(TEXT_SQL['decisions.rs:review_for_page'][0], [conversation, page]);
  if (!row)
    return null;
  const proposal = String(row.proposal_id);
  const [generation, all] = await group(db, conversation, proposal);
  const notes = page === null ? all : all.filter(note => (note.candidate ?? note.baseline)?.pageId === page);
  const baselineMatches = await matches(db, notes);
  const wholeUndoAvailable = !notes.some(note => note.manualEdited);
  const pages: PageReview[] = [];
  for (const note of notes)
    pages.push(await views.withAuthority(db, note));
  return {
    persistenceVersion: notes.some(note => note.saved !== null) ? 2 : 1,
    proposalId: proposal,
    generation,
    pages,
    baselineMatches,
    state: 'pending',
    operationGeneration: generation,
    wholeUndoAvailable,
  };
}

export async function agentReadTextPatchProposal(store: AppStore, conversationId: string, proposalId: string | null, generation: bigint | null, pageId: string | null) {
  const db = await store.connection();
  try {
    if (proposalId !== null) {
      const selected = generation ?? await snapshots.firstGeneration(db.raw, conversationId, proposalId);
      if (selected !== null) {
        return snapshots.read(db.raw, conversationId, proposalId, selected);
      }
    }
    return reviewSelected(db.raw, conversationId, proposalId, pageId);
  } finally {
    await db.close();
  }
}

export async function agentNoteTextPatchConversations(store: AppStore, pageId: string) {
  const db = await store.connection();
  try {
    return (await db.raw.all(TEXT_SQL['decisions.rs:agent_note_text_patch_conversations'][0], [pageId])).map(row => String(row.conversation_id));
  } finally {
    await db.close();
  }
}

export async function reviewSelected(db: Connection, conversation: string, proposal: string | null, page: string | null): Promise<Review | null> {
  const pending = page !== null ? await reviewForPage(db, conversation, page) : await review(db, conversation);
  const sql = TEXT_SQL['decisions.rs:review_selected'];
  let latest: string | null = null;
  if (proposal === null && page === null && pending === null) {
    const row = await db.get(sql[0], [conversation]);
    latest = row ? String(row.proposal_id) : null;
  }
  proposal ??= latest;
  if (proposal === null || pending?.proposalId === proposal)
    return pending;
  const row = await db.get(sql[1], [conversation, proposal]);
  if (!row) {
    const known = await db.get(sql[2], [conversation, proposal]);
    return known && Boolean(Object.values(known)[0]) ? pending : null;
  }
  const receipt = ReceiptSerde.decode(Buffer.from(String(row.result_json)));
  let baselineMatches = true;
  for (const page of receipt.pages) {
    try {
      if (!samePage(await load(db, page.pageId), page))
        baselineMatches = false;
    } catch {
      baselineMatches = false;
    }
  }
  return {
    persistenceVersion: receipt.originals.some(note => note.saved !== null) ? 2 : 1,
    proposalId: proposal,
    generation: receipt.generation,
    pages: receipt.originals.map(views.pageReview),
    baselineMatches,
    wholeUndoAvailable: receipt.action === 'accept' && baselineMatches && !receipt.originals.some(note => note.manualEdited),
    operationGeneration: receipt.generation,
    state: receipt.action,
  };
}

export function agentDecideTextPatch(store: AppStore, request: Decision) {
  return decisionRequests.run(store, request);
}

export async function execute(store: AppStore, request: Decision) {
  let db = await store.connection();
  try {
    const receipt = await existing(db.raw, request);
    if (receipt !== null)
      return receipt;
  } finally {
    await db.close();
  }
  db = await store.connection();
  let notes: PendingNote[];
  try {
    if (request.action === 'undo') {
      const row = await db.raw.get(TEXT_SQL['decisions.rs:execute'][0], [request.conversationId, request.proposalId, request.generation]);
      if (!row)
        throw new Error('accepted proposal generation is unavailable');
      notes = ReceiptSerde.decode(Buffer.from(String(row.result_json))).originals;
    } else {
      notes = (await group(db.raw, request.conversationId, request.proposalId))[1];
    }
  } finally {
    await db.close();
  }
  const targets = new Set(notes.flatMap(note => {
    const page = note.baseline ?? note.candidate;
    return page ? [page.pageId] : [];
  }));
  const guard = await store.textEditors().acquirePages(targets);
  try {
    const receipt = await decide(store, request);
    await guard.complete(receipt.pages);
    return receipt;
  } finally {
    await guard[Symbol.asyncDispose]();
  }
}

export async function decide(store: AppStore, request: Decision) {
  if (request.requestId === '00000000-0000-0000-0000-000000000000' || !['accept', 'reject', 'undo'].includes(request.action)) {
    throw new Error('invalid proposal decision');
  }
  let observations: Observations | undefined;
  if (store.contextSourceProviders() !== null) {
    try {
      const guard = await store.connection();
      let notes: PendingNote[];
      try {
        const previous = await existing(guard.raw, request);
        if (previous !== null)
          return previous;
        if (request.action === 'undo') {
          const row = await guard.raw.get(TEXT_SQL['decisions.rs:execute'][0], [request.conversationId, request.proposalId, request.generation]);
          if (!row)
            throw new Error('accepted proposal generation is unavailable');
          notes = ReceiptSerde.decode(Buffer.from(String(row.result_json))).originals;
        } else {
          notes = (await groupForEdit(guard.raw, request.conversationId, request.proposalId, false))[1];
        }
      } finally {
        await guard.close();
      }
      observations = request.action === 'reject' && notes.every(note => note.saved === null) ? { notRequired: true } : await observe(store, request.conversationId, notes);
    } catch (failure) {
      observations = { failure };
    }
  }
  const db = await store.connection();
  try {
    await db.raw.exec('begin');
    try {
      const receipt = await decideIn(store, db.raw, request, observations);
      await db.raw.exec('commit');
      return receipt;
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

export async function decideIn(store: AppStore, tx: Connection, request: Decision, observations?: Observations): Promise<Receipt> {
  await active(tx, request.conversationId);
  const previous = await existing(tx, request);
  if (previous !== null)
    return previous;
  if (request.action === 'undo')
    return undo(store, tx, request, observations);
  const [generation, notes] = await group(tx, request.conversationId, request.proposalId);
  if (generation !== request.generation) {
    throw new Error('proposal changed; review the latest generation');
  }
  if (request.action === 'reject' && notes.some(note => note.manualEdited)) {
    throw new Error('candidate contains newer manual edits; use inline Undo to preserve input');
  }
  let pages: StoredNote[] = [];
  if (request.action === 'accept') {
    if (!await matches(tx, notes)) {
      throw new Error('saved note changed; preserve edits and regenerate the proposal');
    }
    await authorize(store, tx, request.conversationId, notes, false, observations);
    if (notes.some(note => note.saved !== null)) {
      for (const note of notes) {
        if (noteReview.resolved(note))
          continue;
        note.reviewDocument = structuredClone(note.candidate?.document ?? null);
        note.reviewMetadata = noteReview.metadata(note.candidate);
        note.reviewedMetadata = true;
      }
      await persistence.checkpoint(tx, notes);
    } else {
      await applyChanges(tx, notes.filter(note => !samePage(note.baseline, note.candidate)).map(note => ({ before: structuredClone(note.baseline), after: structuredClone(note.candidate) })));
    }
    for (const note of notes) {
      const page = note.candidate ?? note.baseline;
      if (!page)
        throw new Error('missing note identity');
      pages.push(await load(tx, page.pageId));
    }
  } else if (notes.some(note => note.saved !== null)) {
    if (!await matches(tx, notes)) {
      throw new Error('saved note changed; preserve input before Undo');
    }
    await authorize(store, tx, request.conversationId, notes, true, observations);
    const originals = structuredClone(notes);
    for (const note of originals) {
      noteReview.installDocument(note, noteReview.baselineDocument(note));
    }
    pages = await persistence.checkpoint(tx, originals);
  }
  for (const page of pages) {
    await hbs.synchronizeBaselineIfInitialized(tx, page.pageId, page.document);
  }
  const sql = TEXT_SQL['decisions.rs:decide_in'];
  await tx.run(sql[0], [request.conversationId, request.proposalId, request.action === 'accept' ? 'accepted' : 'rejected']);
  if (request.action === 'accept') {
    for (const note of notes) {
      const page = note.candidate ?? note.baseline;
      if (!page)
        throw new Error('missing page');
      await tx.run(sql[1], [request.conversationId, page.pageId, new TextDecoder().decode(PendingNoteSerde.encode(note))]);
    }
  }
  if (request.action === 'reject') {
    await tx.run(sql[2], [request.conversationId, request.proposalId]);
  }
  const receipt: Receipt = {
    requestId: request.requestId,
    proposalId: request.proposalId,
    action: request.action,
    generation: request.generation,
    pages,
    originals: notes,
  };
  await persist(tx, request, receipt);
  return receipt;
}

export async function existing(db: Connection, request: Decision): Promise<Receipt | null> {
  await active(db, request.conversationId);
  const row = await db.get(TEXT_SQL['decisions.rs:existing'][0], [request.requestId]);
  if (!row)
    return null;
  const receipt = ReceiptSerde.decode(Buffer.from(String(row.result_json)));
  if (row.conversation_id !== request.conversationId || row.proposal_id !== request.proposalId || receipt.action !== request.action || receipt.generation !== request.generation) {
    throw new Error('request ID belongs to a different decision');
  }
  return receipt;
}

async function persist(db: Connection, request: Decision, receipt: Receipt) {
  await db.run(TEXT_SQL['decisions.rs:persist'][0], [
    request.requestId,
    request.conversationId,
    request.proposalId,
    request.action,
    new TextDecoder().decode(ReceiptSerde.encode(receipt)),
  ]);
}

async function undo(store: AppStore, tx: Connection, request: Decision, observations?: Observations): Promise<Receipt> {
  const sql = TEXT_SQL['decisions.rs:undo'];
  const row = await tx.get(sql[0], [request.conversationId, request.proposalId, request.generation]);
  if (!row)
    throw new Error('accepted proposal generation is unavailable');
  const accepted = ReceiptSerde.decode(Buffer.from(String(row.result_json)));
  if (await noteReview.manualPending(tx, accepted.pages)) {
    throw new Error('note has newer manual candidate input; whole-group Undo cannot erase it');
  }
  const notes = accepted.originals;
  if (notes.some(note => note.manualEdited)) {
    throw new Error('note contains newer manual edits; whole-group Undo cannot erase them');
  }
  const originals = structuredClone(notes);
  await authorize(store, tx, request.conversationId, notes, true, observations);
  if (notes.length !== accepted.pages.length) {
    throw new Error('proposal undo metadata no longer matches');
  }
  const changes: PageChange[] = [];
  for (const note of notes) {
    const original = note.baseline ?? note.candidate;
    if (!original)
      throw new Error('missing page');
    const before = accepted.pages.find(page => page.pageId === original.pageId);
    if (!before)
      throw new Error('missing accepted page');
    changes.push({ before: structuredClone(before), after: structuredClone(note.baseline) });
  }
  const pages = await applyChanges(tx, changes);
  for (const page of pages) {
    await hbs.synchronizeBaselineIfInitialized(tx, page.pageId, page.document);
  }
  await tx.run(sql[1], [request.conversationId, request.proposalId]);
  const receipt: Receipt = {
    requestId: request.requestId,
    proposalId: request.proposalId,
    action: 'undo',
    generation: request.generation,
    pages,
    originals,
  };
  await persist(tx, request, receipt);
  return receipt;
}
