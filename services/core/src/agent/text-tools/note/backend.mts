// Original note storage port: replay first, prepare assets outside SQL, revalidate, checkpoint, retain receipt, commit.
import { createHash } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { TextChangeSerde, type TextChange, type TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import type { Connection } from '../../../storage/connection.mts';
import type { NoteBackend } from '../note.mts';
import { StoredNoteSerde, PendingNoteSerde, load } from './storage.mts';
import * as journal from '../journal.mts';
import * as receipt from './receipt.mts';
import * as resources from './resources.mts';
import * as admission from './admission.mts';
import * as delivery from './delivery.mts';
import * as patchJournal from '../patch-journal.mts';
import * as snapshots from '../note-review/snapshots.mts';
import * as persistence from '../note-review/persistence.mts';
import { jsonText, errorText } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

const ChangesSerde = defineSerde<readonly TextChange[]>({ kind: 'array', item: TextChangeSerde.shape });
const optionalStored = defineSerde({ kind: 'option', item: { kind: 'ref', resolve: () => StoredNoteSerde.shape } });
const scalar = (row: Record<string, unknown> | undefined) => {
  if (!row)
    throw new Error('QueryReturnedNoRows');
  return BigInt(Object.values(row)[0] as bigint);
};
const changePaths = (changes: readonly TextChange[]) => changes.flatMap(change => change.destination === null ? [change.path] : [change.path, change.destination]);

export async function read(self: NoteBackend, path: string, saved: boolean, remember: boolean) {
  self = await self.withCurrentInventory([path]);
  const db = await self.store.connection();
  try {
    await self.modelEligible(db.raw);
    const snapshot = await self.snapshot(db.raw, path, saved);
    if (remember)
      await journal.remember(db.raw, self.record, snapshot);
    return snapshot;
  } finally {
    await db.close();
  }
}

export async function preflight(self: NoteBackend, changes: readonly TextChange[]) {
  self = await self.withCurrentInventory(changePaths(changes), changes.map(change => change.after));
  const db = await self.store.connection();
  try {
    await self.prepare(db.raw, changes, 'preflight');
  } finally {
    await db.close();
  }
}

async function signature(db: Connection, conversation: string) {
  const rows = await db.all(TEXT_SQL['note/backend.rs:signature'][0], [conversation]);
  return createHash('sha256').update(encodeJsonValue(rows.map(row => [
    String(row.page_id),
    String(row.proposal_id),
    BigInt(row.generation as bigint),
    String(row.candidate_json),
  ]))).digest('hex');
}

export async function commit(self: NoteBackend, requestId: string, changes: TextChange[]): Promise<TargetResult[]> {
  const input = new TextDecoder().decode(ChangesSerde.encode(changes));
  let db;
  try {
    db = await self.store.connection();
  } catch (cause) {
    return patchJournal.unknownChanges(changes, patchJournal.queryOwnerDiagnostic(self.record, requestId, cause));
  }
  try {
    if (db.raw.inTransaction)
      db.requireRecovery();
    const prior = await receipt.lookup(db.raw, self.record, requestId, input, changes);
    if (prior !== null)
      return prior;
  } finally {
    await db.close();
  }
  self = await self.withCurrentInventory(changePaths(changes), changes.map(change => change.after));
  try {
    db = await self.store.connection();
  } catch (cause) {
    return patchJournal.unknownChanges(changes, patchJournal.queryOwnerDiagnostic(self.record, requestId, cause));
  }
  let group;
  let previousGeneration: bigint;
  let previousSignature: string;
  let previousNotes;
  try {
    if (db.raw.inTransaction)
      db.requireRecovery();
    const prior = await receipt.lookup(db.raw, self.record, requestId, input, changes);
    if (prior !== null)
      return prior;
    group = await self.prepare(db.raw, changes, requestId);
    previousGeneration = scalar(await db.raw.get(TEXT_SQL['note/backend.rs:commit'][0], [self.record.conversation_id]));
    previousSignature = await signature(db.raw, self.record.conversation_id);
    previousNotes = await admission.pendingChanges(self, db.raw, changes);
  } finally {
    await db.close();
  }
  await resources.importAssets(self, group);
  self = await self.withCurrentInventory(changePaths(changes), [], group);
  try {
    db = await self.store.connection();
  } catch (cause) {
    return patchJournal.unknownChanges(changes, patchJournal.queryOwnerDiagnostic(self.record, requestId, cause));
  }
  try {
    if (db.raw.inTransaction)
      db.requireRecovery();
    const prior = await receipt.lookup(db.raw, self.record, requestId, input, changes);
    if (prior !== null)
      return prior;
    try {
      await db.raw.exec('begin immediate');
    } catch (cause) {
      throw new Error(jsonText(patchJournal.prewriteDiagnostic(self.record.conversation_id, requestId, 'note-begin', cause)));
    }
    let results: TargetResult[];
    try {
      const sql = TEXT_SQL['note/backend.rs:commit'];
      await self.modelEligible(db.raw);
      const generationNow = scalar(await db.raw.get(sql[1], [self.record.conversation_id]));
      if (generationNow !== previousGeneration || await signature(db.raw, self.record.conversation_id) !== previousSignature) {
        throw new Error('candidate changed during asset preparation');
      }
      for (const note of group) {
        await resources.checkImports(self, db.raw, note);
        if (note.candidate?.parentId !== null && note.candidate?.parentId !== undefined) {
          await self.authorize(db.raw, note.candidate.parentId, true);
        }
        const base = note.saved ?? note.baseline;
        if (base) {
          await self.authorize(db.raw, base.pageId, true);
          if (!Buffer.from(StoredNoteSerde.encode(await load(db.raw, base.pageId))).equals(Buffer.from(StoredNoteSerde.encode(base)))) {
            throw new Error('saved note changed during asset preparation');
          }
        }
      }
      try {
        await journal.insertSql(db.raw, self.record.conversation_id, requestId, input);
      } catch (cause) {
        throw new Error(cause instanceof journal.BeginFailure ? cause.targetMessage(self.record, requestId) : errorText(cause));
      }
      const generation = scalar(await db.raw.get(sql[2], [self.record.conversation_id]));
      const proposal = 'note-patch:' + createHash('sha256').update(`${self.record.conversation_id}:${requestId}:${generation}`).digest('hex');
      const turnSnapshot = snapshots.forTurn(group, previousNotes);
      await persistence.checkpoint(db.raw, group);
      const frozen = delivery.freeze(turnSnapshot, group, proposal, generation);
      const retained = new Set(group.flatMap(note => {
        const page = note.candidate ?? note.baseline;
        return page ? [page.pageId] : [];
      }));
      for (const old of previousNotes) {
        const page = old.candidate ?? old.baseline;
        if (!page)
          throw new Error('missing prior identity');
        if (!retained.has(page.pageId)) {
          await db.raw.run(sql[3], [self.record.conversation_id, page.pageId]);
          await db.raw.run(sql[4], [self.record.conversation_id, page.pageId]);
        }
      }
      for (const note of group) {
        const page = note.candidate ?? note.baseline;
        if (!page)
          throw new Error('missing note identity');
        await db.raw.run(sql[5], [
          self.record.conversation_id,
          page.pageId,
          proposal,
          generation,
          new TextDecoder().decode(optionalStored.encode(note.baseline)),
          new TextDecoder().decode(PendingNoteSerde.encode(note)),
        ]);
        await resources.retainAssets(db.raw, self.record.conversation_id, note);
      }
      await snapshots.record(db.raw, self.record.conversation_id, proposal, generation, turnSnapshot);
      results = changes.map(change => {
        const path = group.find(note => note.originalPath === change.path || note.path === change.path || change.destination === note.path)?.path ?? change.path;
        const page = group.find(note => note.path === path);
        return {
          path: change.path,
          status: 'applied',
          message: `Note saved with pending review; Keep/Undo remains available. Continue reading at ${path}.`,
          changeId: proposal,
          generation,
          name: (page?.candidate ?? page?.baseline)?.title ?? null,
        };
      });
      try {
        await journal.recordSql(db.raw, self.record.conversation_id, requestId, {
          targets: decodeJsonValue(receipt.TargetsSerde.encode(results)),
          noteDelivery: decodeJsonValue(delivery.ReferenceSerde.encode(frozen)),
        }, true);
      } catch (cause) {
        throw new Error(jsonText(patchJournal.targetDiagnostic(self.record, requestId, 'target-terminal', cause)));
      }
    } catch (message) {
      let rollbackError: unknown | null = null;
      try {
        await db.raw.exec('rollback;');
      } catch (cause) {
        rollbackError = cause;
      }
      if (rollbackError === null && !db.raw.inTransaction)
        throw message;
      const detail = receipt.transactionDetail(self.record, requestId, 'note-rollback', rollbackError);
      db.requireRecovery();
      patchJournal.report(detail);
      return patchJournal.unknownChanges(changes, detail);
    }
    let commitError: unknown | null = null;
    try {
      await db.raw.exec('commit');
    } catch (cause) {
      commitError = cause;
    }
    if (commitError === null && !db.raw.inTransaction)
      return results;
    const detail = receipt.transactionDetail(self.record, requestId, 'note-commit', commitError);
    if (db.raw.inTransaction) {
      try {
        await db.raw.exec('rollback;');
      } catch {
        patchJournal.report(receipt.transactionDetail(self.record, requestId, 'note-rollback', null));
      }
    }
    db.requireRecovery();
    patchJournal.report(detail);
    return patchJournal.unknownChanges(changes, detail);
  } finally {
    await db.close();
  }
}

export async function query(self: NoteBackend, requestId: string) {
  let db;
  try {
    db = await self.store.connection();
  } catch (cause) {
    throw new Error(jsonText(patchJournal.queryOwnerDiagnostic(self.record, requestId, cause)));
  }
  try {
    return await receipt.query(db.raw, self.record, requestId);
  } finally {
    await db.close();
  }
}
