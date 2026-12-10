import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JournalError} from '../../src/agent/repository/journal.mts';

test('journal failures retain private original causes while public codes stay stable', () => {
  const cause = new Error('PRIVATE_SQL'), error = new JournalError('Corrupt', cause);
  assert.equal(error.code, 'Corrupt'); assert.equal(error.cause, cause);
  assert.ok(!JSON.stringify(error).includes('PRIVATE_SQL')); assert.equal(error.message, 'journal content is corrupt or unsupported');
});
