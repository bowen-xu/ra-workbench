// UI rich-document projection. Model-facing tools expose only authoring text.
import type { Connection } from '../../../storage/connection.mts';
import * as textView from '../../../notes/text-view/index.mts';
import { load, type PendingNote } from '../note/storage.mts';
import type { PageReview } from '../decisions.mts';
import { baselineDocument, baselineMetadata, metadata, metadataPending } from './index.mts';
import { ReviewMetadataSerde } from '../note/storage.mts';
import * as chunks from './chunks.mts';
import * as persistence from './persistence.mts';

export function pageReview(note: PendingNote): PageReview {
  const page = note.candidate ?? note.baseline;
  if (!page)
    throw new Error('missing page');
  const kind = note.baseline === null ? 'create' : note.candidate === null ? 'trash' : note.baseline.parentId !== note.candidate.parentId ? 'move' : 'update';
  const reviewDocument = baselineDocument(note);
  const afterDocument = structuredClone(note.candidate?.document ?? null);
  const ranges = chunks.chunks(reviewDocument, afterDocument ?? chunks.empty(page.pageId));
  const accepted = baselineMetadata(note);
  const candidateMetadata = metadata(note.candidate);
  accepted.title = candidateMetadata.title;
  return {
    pageId: page.pageId,
    path: note.path,
    title: page.title,
    kind,
    expectedRevision: (note.saved ?? note.baseline)?.revision ?? null,
    recovery: null,
    before: note.baseline ? textView.render(note.baseline.document, note.baseline.title) : null,
    after: note.candidate ? textView.render(note.candidate.document, note.candidate.title) : null,
    beforeDocument: structuredClone(note.baseline?.document ?? null),
    afterDocument,
    reviewDocument,
    chunks: ranges,
    metadataPending: metadataPending(note),
    structuralMetadataPending: metadataPending(note) && !Buffer.from(ReviewMetadataSerde.encode(accepted)).equals(Buffer.from(ReviewMetadataSerde.encode(candidateMetadata))),
  };
}

export async function withAuthority(db: Connection, note: PendingNote) {
  const page = pageReview(note);
  if (!await persistence.matches(db, note)) {
    const current = await load(db, page.pageId);
    page.recovery = { currentRevision: current.revision, status: current.status };
  }
  return page;
}
