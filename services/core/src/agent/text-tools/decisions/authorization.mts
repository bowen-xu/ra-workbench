// Original and latest resource scopes gate every review/storage transition.
import type { AppStore } from '../../../storage/index.mts';
import { isDeepStrictEqual } from 'node:util';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { InventoryAnswers } from '../../context-session/inventory-questions.mts';
import type { LabelAnswers } from '../../context-session/label-questions.mts';
import type { OwnershipAnswers } from '../../context-session/ownership-questions.mts';
import { extractContextBindingTargets, observeNoteTargets, type NoteTargetObservations } from '../../context-session/note-target-questions.mts';
import { ResourceTools } from '../../context-session/resource-tools.mts';
import type { Connection } from '../../../storage/connection.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import * as submissions from '../../repository/submissions.mts';
import { NoteBackend, checkImports, checkReferences, collectNoteTargetsFromNotes, type PendingNote } from '../note.mts';
import * as scope from '../note/scope.mts';
import { TEXT_SQL } from '../original-sql.mts';

const uuid = defineSerde<string>({ kind: 'uuid' });
type ObservedRecord = {
  record: SubmissionRecord;
  inventories: InventoryAnswers | undefined;
  labels: LabelAnswers | undefined;
  ownership: OwnershipAnswers | undefined;
};
export type Observations = {
  latest: string;
  records: ReadonlyMap<string, ObservedRecord>;
  noteTargets: NoteTargetObservations | undefined;
} | {
  failure: unknown;
} | {
  notRequired: true;
};

export async function observe(store: AppStore, conversation: string, notes: readonly PendingNote[]): Promise<Observations | undefined> {
  if (store.contextSourceProviders() === null)
    return undefined;
  try {
    const guard = await store.connection();
    let latest: string;
    let records: SubmissionRecord[];
    try {
      const row = await guard.raw.get(TEXT_SQL['decisions/authorization.rs:authorize'][0], [conversation]);
      if (!row)
        throw new Error('latest authorization unavailable');
      try {
        latest = uuid.decode(encodeJsonValue(String(row.request_id)));
      } catch {
        throw new Error('invalid latest authorization');
      }
      records = [];
      for (const request of new Set([latest, ...notes.map(note => note.scopeRequestId)])) {
        const record = await submissions.read(guard.raw, conversation, request);
        if (record === null) {
          throw new Error(request === latest ? 'current authorization unavailable' : 'proposal authorization submission is missing');
        }
        records.push(record);
      }
    } finally {
      await guard.close();
    }
    const answers = new Map<string, ObservedRecord>();
    const pendingTargets = collectNoteTargetsFromNotes(notes);
    const contextTargets = extractContextBindingTargets(records);
    const noteTargets = await observeNoteTargets(store, [...pendingTargets.blockIds, ...contextTargets.blockIds], pendingTargets.memberIds, undefined, [], contextTargets.pageIds);
    for (const record of records) {
      const tools = new ResourceTools(store, record);
      answers.set(record.request_id, {
        record,
        inventories: await tools.inventoriesFor(),
        labels: await tools.labelsFor({
          callId: '',
          name: 'research_list_sources',
          namespace: null,
          arguments: {},
        } as never),
        ownership: await tools.ownershipFor(),
      });
    }
    return {
      latest,
      records: answers,
      noteTargets,
    };
  } catch (failure) {
    return { failure };
  }
}

function backend(store: AppStore, record: SubmissionRecord, observations?: Observations) {
  if (observations === undefined)
    return new NoteBackend(store, record);
  if ('failure' in observations)
    throw observations.failure;
  if ('notRequired' in observations) {
    throw new Error('authorization changed; read the latest authorization before deciding');
  }
  const observed = observations.records.get(record.request_id);
  if (observed === undefined || !isDeepStrictEqual(record, observed.record)) {
    throw new Error('authorization changed; read the latest authorization before deciding');
  }
  return new NoteBackend(store, record, null, observed.inventories, observed.labels, observed.ownership, observations.noteTargets);
}

export async function authorize(store: AppStore, db: Connection, conversation: string, notes: readonly PendingNote[], restore: boolean, observations?: Observations) {
  const row = await db.get(TEXT_SQL['decisions/authorization.rs:authorize'][0], [conversation]);
  if (!row)
    throw new Error('latest authorization unavailable');
  let latestRequest: string;
  try {
    latestRequest = uuid.decode(encodeJsonValue(String(row.request_id)));
  } catch {
    throw new Error('invalid latest authorization');
  }
  if (observations !== undefined && 'latest' in observations && observations.latest !== latestRequest) {
    throw new Error('authorization changed; read the latest authorization before deciding');
  }
  const latest = await submissions.read(db, conversation, latestRequest);
  if (latest === null)
    throw new Error('current authorization unavailable');
  for (const note of notes) {
    const record = await submissions.read(db, conversation, note.scopeRequestId);
    if (record === null) {
      throw new Error('proposal authorization submission is missing');
    }
    const owner = backend(store, record, observations);
    await checkImports(owner, db, note);
    if (!restore)
      await checkReferences(owner, db, notes, note);
    const target = note.baseline?.pageId ?? await scope.creationSource(owner, db, note);
    const restoreAccess = restore || note.saved?.status === 'trashed';
    if (restoreAccess) {
      await owner.authorizeRestore(db, target);
    } else {
      await owner.authorize(db, target, true);
    }
    if (latestRequest !== note.scopeRequestId) {
      scope.retainsScope(record, latest, target);
      const current = backend(store, latest, observations);
      await checkImports(current, db, note);
      if (!restore)
        await checkReferences(current, db, notes, note);
      if (restoreAccess) {
        await current.authorizeRestore(db, target);
      } else {
        await current.authorize(db, target, true);
      }
    }
    const before = note.baseline === null ? undefined : note.baseline.parentId;
    const after = note.candidate === null ? undefined : note.candidate.parentId;
    const parent = note.candidate?.parentId;
    if (before !== after && parent !== null && parent !== undefined) {
      await owner.authorize(db, parent, true);
      await backend(store, latest, observations).authorize(db, parent, true);
    }
  }
}
