/** Requests that one embed block reads its content again. Core's reference
 * notices use it: a holder that took a notice asks for the block at the place
 * the link names, and only that block answers. */

export interface NoteEmbedRefreshRequest {
  readonly kind: string;
  readonly targetId: string;
  readonly placementId: string;
}

const blocks = new Map<string, Set<(request: NoteEmbedRefreshRequest) => void>>();

const keyOf = (request: NoteEmbedRefreshRequest): string => `${JSON.stringify([request.kind, request.targetId, request.placementId])}`;

/** `read` runs while a block at this place is mounted. Two surfaces may show
 * the same block; each of them reads. */
export function registerNoteEmbedRefresh(request: NoteEmbedRefreshRequest, read: () => void): () => void {
  const key = keyOf(request);
  const readers = blocks.get(key) ?? new Set();
  readers.add(read);
  blocks.set(key, readers);
  return () => {
    readers.delete(read);
    if (readers.size === 0 && blocks.get(key) === readers) blocks.delete(key);
  };
}

export function requestNoteEmbedRefresh(request: NoteEmbedRefreshRequest): void {
  for (const read of [...(blocks.get(keyOf(request)) ?? [])]) read(request);
}
