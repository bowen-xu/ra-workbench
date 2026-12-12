import { SqlRepositoryError } from '../repository/sql-error.mts';
// The compact history fence belongs to the exact original frozen submission.
import { WorkspaceSubmissionError, validateScope, type WorkspaceSubmissionService, type WorkspaceSubmissionReceipt, type PreparedWorkspaceSubmission } from '../workspace-submission.mts';
import type { AgentModelResolver } from '../model.mts';
import { SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../storage/connection.mts';
import * as submissions from '../repository/submissions.mts';
import { WORKSPACE_SUBMISSION_SQL as SQL } from './original-sql.mts';
import { confirmBinding } from './scope.mts';

const trim = (text: string) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

export interface PreparedWorkspaceCompaction {
  submission: PreparedWorkspaceSubmission;
  expectedRevision: bigint;
}

export async function restoreCompaction(self: WorkspaceSubmissionService, models: AgentModelResolver, receipt: WorkspaceSubmissionReceipt): Promise<PreparedWorkspaceCompaction> {
  let expectedRevision: bigint;
  try {
    expectedRevision = await self.workerRetention().spawn(async () => {
      // The package that provides the conversation's kind confirms the scope before Core takes its connection; the transaction then checks the binding alone.
      const scope = await confirmBinding(self, receipt);
      const db = await self.store.connection().catch(() => {
        throw new WorkspaceSubmissionError('Unavailable');
      });
      try {
        await scope.checkBinding(db.raw);
        const record = await submissions.read(db.raw, receipt.conversation_id, receipt.request_id);
        if (record === null) {
          throw new WorkspaceSubmissionError('Input', new SubmissionError('NotFound'));
        }
        validateScope(record, receipt.resource_id);
        if (trim(record.input.text) !== '/compact') {
          throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
        }
        const revision = await readIn(db.raw, receipt.conversation_id, receipt.request_id);
        if (revision === null) {
          throw new WorkspaceSubmissionError('Input', new SubmissionError('NotFound'));
        }
        return revision;
      } finally {
        await db.close();
      }
    });
  } catch (cause) {
    if (cause instanceof WorkspaceSubmissionError)
      throw cause;
    throw new WorkspaceSubmissionError('Unavailable');
  }
  return { submission: await self.restore(models, receipt), expectedRevision };
}

export async function readIn(db: Connection, conversation: string, request: string): Promise<bigint | null> {
  const sql = SQL['compaction.rs:read_in'];
  try {
    const row = await db.get(sql[0]);
    if (!row)
      throw new Error('QueryReturnedNoRows');
    if (!Boolean(Object.values(row)[0])) {
      const migration = await db.get(sql[1]);
      if (!migration)
        throw new Error('QueryReturnedNoRows');
      if (BigInt(Object.values(migration)[0] as bigint) < 213n)
        return null;
      throw new WorkspaceSubmissionError('Input', new SubmissionError('Corrupt'));
    }
    const saved = await db.get(sql[2], [conversation, request]);
    if (!saved)
      return null;
    const revision = BigInt(saved.expected_revision as bigint);
    if (revision < 0n || revision > 9007199254740991n) {
      throw new WorkspaceSubmissionError('Input', new SubmissionError('Corrupt'));
    }
    return revision;
  } catch (cause) {
    throw cause instanceof WorkspaceSubmissionError ? cause : new WorkspaceSubmissionError('Sql', cause);
  }
}

export async function checkPrepareIn(tx: Connection, conversation: string, request: string, text: string, expected: bigint | null) {
  const saved = await readIn(tx, conversation, request);
  if (expected === null && saved !== null || expected !== null && saved !== null && expected !== saved) {
    throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
  }
  if (expected !== null && saved === null) {
    let existing;
    try {
      existing = await submissions.readSql(tx, conversation, request);
    } catch (cause) {
      if (!(cause instanceof SqlRepositoryError))
        throw cause;
      throw new WorkspaceSubmissionError(cause.kind === 'Domain' ? 'Input' : 'Sql', cause.original);
    }
    if (trim(text) !== '/compact' || existing !== null && existing !== undefined) {
      throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
    }
    let row;
    try {
      row = await tx.get(SQL['compaction.rs:check_prepare_in'][0], [conversation]);
      if (!row)
        throw new Error('QueryReturnedNoRows');
    } catch (cause) {
      throw new WorkspaceSubmissionError('Sql', cause);
    }
    if (BigInt(row.durable_count as bigint) !== expected) {
      throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
    }
  }
}

export async function freezeIn(tx: Connection, record: SubmissionRecord, expected: bigint | null) {
  if (expected === null)
    return;
  const saved = await readIn(tx, record.conversation_id, record.request_id);
  if (saved !== null) {
    if (saved !== expected) {
      throw new WorkspaceSubmissionError('Input', new SubmissionError('Conflict'));
    }
  } else {
    try {
      await tx.run(SQL['compaction.rs:freeze_in'][0], [record.conversation_id, record.request_id, expected]);
    } catch (cause) {
      throw new WorkspaceSubmissionError('Sql', cause);
    }
  }
}
