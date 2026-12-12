// Proposal snapshots scope recovery to addressed resources, never to the whole conversation.
import type { Connection } from '../../../storage/connection.mts';
import type { TextChange } from '@research-assistant/agent-core/text-patch/backend';
import * as address from '@research-assistant/agent-core/text-patch/address';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { NoteBackend } from '../note.mts';
import * as storage from './storage.mts';
import { StoredNoteSerde, type PendingNote } from './storage.mts';

const uuid = defineSerde<string>({ kind: 'uuid' });
const isUuid = (value: string) => {
  try {
    uuid.decode(Buffer.from('"' + value + '"'));
    return true;
  } catch {
    return false;
  }
};

export async function targets(backend: NoteBackend, db: Connection, paths: readonly string[], includeRelated: boolean) {
  const targets = new Set<string>();
  for (const path of paths) {
    let leaf: string | null = null;
    try {
      leaf = address.parse(path).at(-1) ?? null;
    } catch { }
    const [parent, name] = await backend.location(db, path, includeRelated ? leaf : null);
    if (includeRelated && parent !== null)
      targets.add(parent);
    if (isUuid(name)) {
      targets.add(name);
    } else {
      for (const page of await storage.pendingAliasTargets(db, backend.record.conversation_id, path)) {
        targets.add(page);
      }
    }
  }
  if (includeRelated) {
    for (const note of await storage.pendingForTargets(db, backend.record.conversation_id, targets)) {
      const page = note.candidate ?? note.baseline;
      if (page)
        targets.add(page.pageId);
    }
  }
  return new Set([...targets].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
}

export async function pendingChanges(backend: NoteBackend, db: Connection, changes: readonly TextChange[]) {
  const paths = changes.flatMap(change => change.destination === null ? [change.path] : [change.path, change.destination]);
  return storage.pendingForTargets(db, backend.record.conversation_id, await targets(backend, db, paths, true));
}

export async function checkSaved(db: Connection, note: PendingNote, request: string) {
  const base = note.saved ?? note.baseline;
  if (base) {
    const current = await storage.load(db, base.pageId);
    if (!Buffer.from(StoredNoteSerde.encode(current)).equals(Buffer.from(StoredNoteSerde.encode(base)))) {
      throw new Error(`MODEL_NOTE_PROPOSAL_STALE: saved note changed; page=${base.pageId}; expectedRevision=${base.revision}; currentRevision=${current.revision}; request=${request}; preserve saved input and review this proposal`);
    }
  }
}
