// Exact prepared edits, per-target receipts and original-identity recovery share one call journal.
import type { TextTools } from './index.mts';
import { parse, type Hunk } from '@research-assistant/agent-core/text-patch';
import { prepare, type TargetResult, type TextChange } from '@research-assistant/agent-core/text-patch/backend';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import * as journal from './journal.mts';
import * as patchJournal from './patch-journal.mts';
import * as patchPreview from './patch-preview.mts';
import * as pluginText from './plugin-text-backend.mts';
import * as noteDelivery from './note-delivery.mts';
import { NoteBackend } from './note.mts';
import { DeliveryError, diagnostic } from './note/delivery.mts';
import type { Guard } from './editor-barrier.mts';
import { TargetsSerde } from './note/receipt.mts';
import { field, object, jsonText, errorText, requireObject } from './json.mts';

const path = (hunk: Hunk) => hunk.path;

function summary(results: readonly TargetResult[], previews: readonly JsonValue[]): JsonValue {
  const declined = results.length !== 0 && results.every(result => {
    if (result.status !== 'failed')
      return false;
    try {
      const reason = decodeJsonValue(Buffer.from(result.message));
      return field(reason, 'code') === 'edit_declined' || pluginText.validationDeclined(reason);
    } catch {
      return false;
    }
  });
  const success = results.some(result => result.status === 'applied' || result.status === 'proposed');
  const failure = results.some(result => result.status === 'failed' || result.status === 'unknown');
  const value: Record<string, JsonValue> = {
    status: declined ? 'declined' : success && failure ? 'partial' : results.some(result => result.status === 'unknown') ? 'unknown' : failure ? 'failed' : 'complete',
    targets: decodeJsonValue(TargetsSerde.encode(results as TargetResult[])),
  };
  pluginText.publicFeedback(value);
  const diffs = patchPreview.applied(previews, results);
  if (diffs.length !== 0)
    value.fileDiffs = diffs;
  return value;
}

async function save(self: TextTools, callId: string, value: JsonValue, results: readonly TargetResult[], stage: patchJournal.CallSave) {
  const db = await patchJournal.savePatchCall(self, callId, value, results, stage);
  await db.close();
}

export async function apply(self: TextTools, callId: string, patch: string): Promise<JsonValue> {
  callId = `${self.record.request_id}:${callId}`;
  const hunks = parse(patch);
  let db;
  try {
    db = await self.store.connection();
  } catch (cause) {
    const detail = patchJournal.ownerDiagnostic(self.record, callId, 'journal-begin-read', cause);
    patchJournal.report(detail);
    return patchJournal.unknown({ targets: [] }, detail);
  }
  let prior: JsonValue | null;
  try {
    try {
      prior = await journal.beginSql(db.raw, self.record.conversation_id, callId, patch);
    } catch (cause) {
      if (cause instanceof journal.BeginFailure) {
        if (cause.uncertain()) {
          const detail = cause.detail(self.record.conversation_id, self.record.request_id, callId);
          patchJournal.callIdentity(detail, self.record, callId);
          patchJournal.report(detail);
          return patchJournal.unknown({ targets: [] }, detail);
        }
        throw new Error(cause.callMessage(self.record, callId));
      }
      throw cause;
    }
  } finally {
    await db.close();
  }
  if (prior !== null) {
    if (field(prior, 'status') !== 'unknown') {
      if (field(prior, 'noteDelivery') !== undefined) {
        let targets;
        try {
          targets = pluginText.decodeTargets(field(prior, 'targets') ?? null);
        } catch {
          return patchJournal.unknown(prior, diagnostic(self.record, callId, new DeliveryError('Invalid')));
        }
        return noteDelivery.finishNoteDelivery(self, callId, prior, targets, null);
      }
      return prior;
    }
    return recover(self, callId, hunks, prior);
  }
  const notePaths = hunks.filter(hunk => self.isNotePath(path(hunk))).map(path);
  for (const hunk of hunks) {
    if (hunk.kind === 'updateFile' && hunk.movePath !== null && self.isNotePath(hunk.movePath)) {
      notePaths.push(hunk.movePath);
    }
  }
  let editorGuard: Guard | null = null;
  let noteFlushError: string | null = null;
  if (notePaths.length !== 0) {
    try {
      const targets = await new NoteBackend(self.store, self.record).editorTargets(notePaths, true);
      editorGuard = await self.store.textEditors().acquirePages(targets);
    } catch (cause) {
      noteFlushError = errorText(cause);
    }
  }
  try {
    const results: TargetResult[] = [];
    const previews: JsonValue[] = [];
    const notes: TextChange[] = [];
    let noteFailure = false;
    for (const [index, hunk] of hunks.entries()) {
      const target = path(hunk);
      try {
        if (self.isNotePath(target) && noteFlushError !== null) {
          throw new Error(noteFlushError);
        }
        const backend = await self.backend(target);
        const before = hunk.kind === 'addFile' ? null : await backend.read(target, false, false);
        const change = prepare(hunk, before);
        previews.push(patchPreview.preview(change));
        if (!self.isNotePath(target))
          await backend.preflight([change]);
        if (self.isNotePath(target)) {
          notes.push(change);
        } else {
          const request = callId + ':file:' + index;
          try {
            results.push(...await backend.commit(request, [change]));
          } catch (cause) {
            results.push({
              path: target,
              status: 'failed',
              message: errorText(cause),
              changeId: null,
              generation: null,
              name: null,
            });
          }
        }
      } catch (cause) {
        if (self.isNotePath(target))
          noteFailure = true;
        results.push({
          path: target,
          status: 'failed',
          message: errorText(cause),
          changeId: null,
          generation: null,
          name: null,
        });
      }
      const value = summary(results, previews);
      try {
        await save(self, callId, value, results, 'progress');
      } catch (cause) {
        if (cause instanceof patchJournal.SaveFailure)
          return cause.intoResult();
        throw cause;
      }
      if (results.some(result => result.status === 'unknown'))
        return value;
    }
    if (notes.length !== 0) {
      if (noteFailure) {
        for (const change of notes) {
          results.push({
            path: change.path,
            status: 'failed',
            message: 'Related note targets failed; candidate group was not changed.',
            changeId: null,
            generation: null,
            name: null,
          });
        }
      } else {
        const backend = await self.backend(notes[0]!.path);
        const request = callId + ':notes';
        const paths = notes.map(change => change.path);
        let preflightFailure: string | null = null;
        try {
          await backend.preflight(notes);
        } catch (cause) {
          preflightFailure = errorText(cause);
        }
        if (preflightFailure !== null) {
          for (const path of paths) {
            results.push({
              path,
              status: 'failed',
              message: preflightFailure,
              changeId: null,
              generation: null,
              name: null,
            });
          }
        } else {
          const progress = summary(results, previews);
          noteDelivery.mark(progress, callId);
          try {
            await save(self, callId, progress, results, 'progress');
          } catch (cause) {
            if (cause instanceof patchJournal.SaveFailure)
              return cause.intoResult();
            throw cause;
          }
          try {
            results.push(...await backend.commit(request, notes));
          } catch (cause) {
            for (const path of paths) {
              results.push({
                path,
                status: 'failed',
                message: errorText(cause),
                changeId: null,
                generation: null,
                name: null,
              });
            }
          }
        }
      }
    }
    let result = summary(results, previews);
    if (results.some(target => notePaths.includes(target.path) && (target.status === 'applied' || target.status === 'unknown'))) {
      noteDelivery.mark(result, callId);
    }
    try {
      await save(self, callId, result, results, 'terminal');
    } catch (cause) {
      if (cause instanceof patchJournal.SaveFailure)
        return cause.intoResult();
      throw cause;
    }
    const guard = editorGuard;
    editorGuard = null;
    return await noteDelivery.finishNoteDelivery(self, callId, result, results, guard);
  } finally {
    if (editorGuard)
      await editorGuard[Symbol.asyncDispose]();
  }
}

export async function recover(self: TextTools, callId: string, hunks: readonly Hunk[], prior: JsonValue): Promise<JsonValue> {
  const diffs = field(prior, 'fileDiffs');
  const previews = Array.isArray(diffs) ? structuredClone(diffs) : [];
  let results: TargetResult[];
  try {
    results = pluginText.decodeTargets(field(prior, 'targets') ?? null);
  } catch {
    const detail = new journal.BeginFailure('Corrupt').detail(self.record.conversation_id, self.record.request_id, callId);
    patchJournal.callIdentity(detail, self.record, callId);
    patchJournal.report(detail);
    return patchJournal.unknown({ targets: [] }, detail);
  }
  const failures: JsonValue[] = [];
  for (const [index, hunk] of hunks.entries()) {
    const target = path(hunk);
    if (results.some(result => result.path === target && result.status !== 'unknown')) {
      continue;
    }
    const previous = results.find(result => result.path === target);
    results = results.filter(result => result.path !== target);
    const targetRequest = `${callId}:${self.isNotePath(target) ? 'notes' : `file:${index}`}`;
    let backend;
    try {
      backend = await self.backend(target);
    } catch { }
    let receipt: TargetResult[] | null = null;
    let error: string | null = null;
    try {
      receipt = backend ? await backend.query(targetRequest) : null;
    } catch (cause) {
      error = errorText(cause);
    }
    if (receipt !== null) {
      for (const result of receipt) {
        if (!results.some(saved => saved.path === result.path)) {
          results.push(structuredClone(result));
        }
      }
    } else {
      const detail = patchJournal.unavailableReceipt(self.record, targetRequest, error);
      patchJournal.callIdentity(detail, self.record, callId);
      results.push(previous ?? {
        path: target,
        status: 'unknown',
        name: null,
        message: jsonText(detail),
        changeId: null,
        generation: null,
      });
      if (error !== null)
        failures.push(detail);
    }
  }
  let value = summary(results, previews);
  const intent = field(prior, 'noteDelivery');
  if (intent !== undefined)
    requireObject(value).noteDelivery = structuredClone(intent);
  for (const detail of failures)
    value = patchJournal.unknown(value, detail);
  try {
    await save(self, callId, value, results, 'recovery');
  } catch (cause) {
    if (cause instanceof patchJournal.SaveFailure)
      return cause.intoResult();
    throw cause;
  }
  return noteDelivery.finishNoteDelivery(self, callId, value, results, null);
}
// Same Core bindings used by the original in-module regression tests.
export { summary };
