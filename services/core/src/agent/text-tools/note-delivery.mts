// Notify the existing editor receipt consumer; no note write is reopened here.
import type { TextTools } from './index.mts';
import type { TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Guard } from './editor-barrier.mts';
import * as delivery from './note/delivery.mts';
import * as patchJournal from './patch-journal.mts';
import * as journal from './journal.mts';
import { field, object, sameJson, requireObject } from './json.mts';

export function mark(value: JsonValue, call: string) {
  requireObject(value).noteDelivery = { schemaVersion: 1n, targetRequestId: `${call}:notes` };
}

export async function finishNoteDelivery(self: TextTools, call: string, value: JsonValue, targets: readonly TargetResult[], guard: Guard | null): Promise<JsonValue> {
  let ownedGuard = guard;
  try {
    const intent = field(value, 'noteDelivery');
    if (intent === undefined) {
      if (ownedGuard) {
        const complete = ownedGuard;
        ownedGuard = null;
        await complete.complete([]);
      }
      return value;
    }
    if (targets.some(target => target.status === 'unknown'))
      return value;
    try {
      if (!sameJson(intent, { schemaVersion: 1n, targetRequestId: `${call}:notes` })) {
        throw new delivery.DeliveryError('Invalid');
      }
      let db;
      try {
        db = await self.store.connection();
      } catch (cause) {
        throw new delivery.DeliveryError('Owner', cause);
      }
      let receipt;
      try {
        receipt = await delivery.read(db.raw, self.record, `${call}:notes`);
      } finally {
        await db.close();
      }
      if (!receipt)
        throw new delivery.DeliveryError('Missing');
      try {
        if (ownedGuard) {
          const complete = ownedGuard;
          ownedGuard = null;
          await complete.tryCompleteReview(receipt.pages, receipt.reviews);
        } else {
          await self.store.textEditors().publishReviewReceipt(receipt.pages, receipt.reviews);
        }
      } catch {
        throw new delivery.DeliveryError('Publish');
      }
    } catch (cause) {
      if (!(cause instanceof delivery.DeliveryError))
        throw cause;
      const detail = delivery.diagnostic(self.record, call, cause);
      patchJournal.report(detail);
      value = patchJournal.unknown(value, detail);
      let db;
      try {
        db = await self.store.connection();
      } catch (error) {
        patchJournal.report(patchJournal.ownerDiagnostic(self.record, call, 'call-recovery', error));
        return value;
      }
      try {
        try {
          await journal.recordSql(db.raw, self.record.conversation_id, call, value, false);
        } catch (error) {
          patchJournal.report(patchJournal.callDiagnostic(self.record, call, 'call-recovery', error));
        }
      } finally {
        await db.close();
      }
    }
    return value;
  } finally {
    if (ownedGuard)
      await ownedGuard[Symbol.asyncDispose]();
  }
}
