// Version-one compatibility keeps the exact same file backend, lease and original application journal.
import type { FileBackend } from './file.mts';
import type { ToolCall } from '@research-assistant/agent-core/model';
import type { ToolOutput } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { TextPatchOperation } from '../workspace.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import * as journal from './journal.mts';
import * as patchJournal from './patch-journal.mts';
import * as patchDiagnostic from './patch-diagnostic.mts';
import { jsonText, field, errorText } from './json.mts';

const RequestSerde = defineSerde<{
  operations: TextPatchOperation[];
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    operations: {
      shape: {
        kind: 'array',
        item: {
          kind: 'struct',
          denyUnknown: true,
          fields: {
            path: { shape: { kind: 'string' } },
            before: { shape: { kind: 'option', item: { kind: 'string' } } },
            after: { shape: { kind: 'option', item: { kind: 'string' } } },
          },
        },
      },
    },
  },
});
type LegacyOutcome = {
  kind: 'Confirmed';
  output: ToolOutput;
} | {
  kind: 'Unknown';
  error: Error;
};

function savedOutcome(saved: JsonValue, record: SubmissionRecord): LegacyOutcome {
  return field(saved, 'status') === 'unknown' ? { kind: 'Unknown', error: patchDiagnostic.outcomeError(record, saved, []) } : {
    kind: 'Confirmed',
    output: { is_error: typeof field(saved, 'error') === 'string', content: jsonText(saved) },
  };
}

export async function legacy(self: FileBackend, call: ToolCall): Promise<ToolOutput> {
  let outcome: LegacyOutcome;
  try {
    outcome = await legacyOutcome(self, call);
  } catch (cause) {
    return {
      is_error: true,
      content: jsonText({ error: 'patch_conflict', message: errorText(cause) }),
    };
  }
  if (outcome.kind === 'Unknown')
    throw outcome.error;
  return outcome.output;
}

async function legacyOutcome(self: FileBackend, call: ToolCall): Promise<LegacyOutcome> {
  let args;
  try {
    args = RequestSerde.decode(encodeJsonValue(call.arguments));
  } catch {
    throw new Error('invalid version-one patch');
  }
  const input = jsonText(call.arguments);
  const callId = `${self.record.request_id}:${call.callId}`;
  let db;
  try {
    db = await self.store.connection();
  } catch (cause) {
    const detail = patchJournal.ownerDiagnostic(self.record, callId, 'journal-begin-read', cause);
    patchJournal.report(detail);
    return { kind: 'Unknown', error: patchDiagnostic.detailError(self.record, detail) };
  }
  try {
    try {
      const prior = await journal.lookupSql(db.raw, self.record.conversation_id, callId, input);
      if (prior !== null)
        return savedOutcome(prior, self.record);
    } catch (cause) {
      if (cause instanceof journal.BeginFailure) {
        if (cause.uncertain()) {
          const detail = cause.detail(self.record.conversation_id, self.record.request_id, callId);
          patchJournal.callIdentity(detail, self.record, callId);
          patchJournal.report(detail);
          return { kind: 'Unknown', error: patchDiagnostic.detailError(self.record, detail) };
        }
        throw new Error(cause.callMessage(self.record, callId));
      }
      throw cause;
    }
  } finally {
    await db.close();
  }
  return self.withLease(async (backend, db, lease, _expected, _grant, scope) => {
    const receipt = await backend.receiptIn(db, scope);
    const operations: TextPatchOperation[] = [];
    for (const operation of args.operations) {
      operations.push({
        ...operation,
        path: await backend.pathIn(db, `workspace/${receipt.resource_id}/${operation.path}`, true, scope),
      });
    }
    let prior: JsonValue | null;
    try {
      prior = await journal.beginSql(db, backend.record.conversation_id, callId, input);
    } catch (cause) {
      if (cause instanceof journal.BeginFailure) {
        if (cause.uncertain()) {
          const detail = cause.detail(backend.record.conversation_id, backend.record.request_id, callId);
          patchJournal.callIdentity(detail, backend.record, callId);
          patchJournal.report(detail);
          return { kind: 'Unknown', error: patchDiagnostic.detailError(backend.record, detail) };
        }
        throw new Error(cause.callMessage(backend.record, callId));
      }
      throw cause;
    }
    if (prior !== null)
      return savedOutcome(prior, backend.record);
    let value: JsonValue;
    try {
      const changes = await lease.applyTextOperations(operations);
      value = {
        status: 'applied',
        changes: changes.map(change => ({ path: change.path, kind: change.kind })),
      };
    } catch (cause) {
      value = {
        error: 'patch_conflict',
        message: 'Modification was not confirmed: ' + errorText(cause) + '. Inspect the original copy before retrying.',
        status: 'unknown',
      };
    }
    const outcome = savedOutcome(value, backend.record);
    let recorded: unknown | null = null;
    try {
      await journal.recordSql(db, backend.record.conversation_id, callId, value, true);
    } catch (cause) {
      recorded = cause;
    }
    if (outcome.kind === 'Unknown') {
      if (recorded !== null) {
        const detail = patchJournal.callDiagnostic(backend.record, callId, 'legacy-terminal', recorded);
        patchJournal.report(detail);
        return { kind: 'Unknown', error: patchDiagnostic.detailError(backend.record, detail) };
      }
      return outcome;
    }
    if (recorded !== null) {
      const detail = patchJournal.callDiagnostic(backend.record, callId, 'legacy-terminal', recorded);
      const unknown = patchJournal.unknown(value, detail);
      try {
        await journal.recordSql(db, backend.record.conversation_id, callId, unknown, false);
      } catch (error) {
        patchJournal.report(field(unknown, 'storageFailure') ?? null);
        patchJournal.report(patchJournal.callDiagnostic(backend.record, callId, 'legacy-recovery', error));
      }
      return { kind: 'Unknown', error: patchDiagnostic.outcomeError(backend.record, unknown, []) };
    }
    return outcome;
  });
}
