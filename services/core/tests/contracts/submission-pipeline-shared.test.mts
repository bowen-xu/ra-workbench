import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SteeringError } from '@research-assistant/agent-core/steering';
import { PluginDataError, PluginDeclaredError } from '../../src/plugin-data/errors.mts';
import {
  classifyPluginPreparationFailure,
  computePreparationReceiptIdentity,
  runRetainedOwned,
  verifyTurnSubmissionScope,
} from '../../src/agent/submission-pipeline/index.mts';
import { migrate } from '../../src/storage/testing-migrations.mts';
import { openFixtureConnection } from '../original/agent/sqlite-fixture-owner.mts';

test('shared submission pipeline computes deterministic receipt fingerprints and classifies plugin preparation failures consistently', () => {
  const opId = randomUUID();
  const idA = computePreparationReceiptIdentity({
    operationId: opId,
    family: 'agent.submission.prepare',
    version: 1,
    payload: { b: 2, a: 1 },
  });
  const idB = computePreparationReceiptIdentity({
    operationId: opId,
    family: 'agent.submission.prepare',
    version: 1,
    payload: { a: 1, b: 2 },
  });
  assert.deepEqual(Buffer.from(idA.fingerprint), Buffer.from(idB.fingerprint));

  assert.deepEqual(
    classifyPluginPreparationFailure(new PluginDeclaredError('unbound', 'missing resource', {})),
    { kind: 'unbound' },
  );
  assert.deepEqual(
    classifyPluginPreparationFailure(new PluginDeclaredError('invalid_input', 'bad payload', {})),
    { kind: 'invalid_input' },
  );
  assert.deepEqual(
    classifyPluginPreparationFailure(
      new PluginDeclaredError('conflict', 'stale revision', {
        epoch: '20000000-0000-4000-8000-000000000001',
        sqlFence: '42',
        phase: 'custom-phase',
        safeCause: 'revision_conflict',
        sqliteCode: 'SQLITE_ABORT',
        sqliteExtendedCode: 4,
      }),
    ),
    {
      kind: 'declared_storage',
      sqlKind: 'Conflict',
      declaredCode: 'conflict',
      epoch: '20000000-0000-4000-8000-000000000001',
      sqlFence: '42',
      phase: 'custom-phase',
      safeCause: 'revision_conflict',
      sqliteCode: 'SQLITE_ABORT',
      sqliteExtendedCode: 4,
    },
  );
  assert.deepEqual(
    classifyPluginPreparationFailure(new PluginDataError('plugin_backend_exited', 'exited', 'rolledBack')),
    { kind: 'machinery', outcomeUnknown: false },
  );
  assert.deepEqual(
    classifyPluginPreparationFailure(new PluginDataError('plugin_data_storage_error', 'unknown', 'unknown')),
    { kind: 'machinery', outcomeUnknown: true },
  );
});

test('shared steering scope verifier maps unbound bindings and missing turns to Closed while preserving domain errors', async t => {
  const db = await openFixtureConnection();
  t.after(async () => {
    if (db.open) await db.close();
  });
  await migrate(db);

  const value = await runRetainedOwned(async () => 42, () => new Error('worker failed'));
  assert.equal(value, 42);

  const conversationId = randomUUID();
  const turnId = randomUUID();

  // Unbound error from adapter -> SteeringError('Closed')
  await assert.rejects(
    verifyTurnSubmissionScope(
      db,
      { conversation_id: conversationId, turn_id: turnId },
      {
        async checkBinding() {
          throw new Error('unbound');
        },
        isUnboundError: err => err instanceof Error && err.message === 'unbound',
        validateSubmissionRecord() {},
      },
    ),
    err => err instanceof SteeringError && err.code === 'Closed',
  );

  // Bound adapter, but turn does not exist in agent_submissions -> SteeringError('Closed')
  await assert.rejects(
    verifyTurnSubmissionScope(
      db,
      { conversation_id: conversationId, turn_id: turnId },
      {
        async checkBinding() {},
        isUnboundError: () => false,
        validateSubmissionRecord() {},
      },
    ),
    err => err instanceof SteeringError && err.code === 'Closed',
  );
});
